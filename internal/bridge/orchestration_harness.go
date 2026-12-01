package bridge

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

const (
	formalProofNotesFileName       = "proof-notes.md"
	formalProofFollowupStart       = "<!-- bridge-followups:start -->"
	formalProofFollowupEnd         = "<!-- bridge-followups:end -->"
	formalProofFollowupWindow      = 8
	formalProofFollowupPromptLimit = 2 * 1024
	formalProofArchiveEntries      = 4096
	formalProofArchiveFileBytes    = 64 << 20
	formalProofArchiveTotalBytes   = 256 << 20
	formalProofTarMetadataBytes    = 16 << 20
)

var formalProofFollowupPattern = regexp.MustCompile(`(?ms)\n?### 请求 ([0-9]+)\n\n` + "```text\\n" + `(.*?)\n` + "```\\n?")

type formalProofFollowup struct {
	Sequence string
	Prompt   string
}

type formalProofHarnessResult struct {
	RunDir        string
	ProjectDir    string
	NotesPath     string
	Assistant     string
	Created       bool
	Followup      bool
	Extracted     []string
	Copied        []string
	Prompt        string
	BootstrapNote string
}

type formalProofPromptMarker struct {
	SchemaVersion string `json:"schemaVersion"`
	Digest        string `json:"digest"`
	Initial       bool   `json:"initial"`
	Applied       bool   `json:"applied"`
}

type formalProofHarnessFile struct {
	Name     string
	MimeType string
	Raw      []byte
}

func prepareFormalProofHarness(cfg *config.Config, payload protocol.OrchestrationStartPayload, baseCWD string) (formalProofHarnessResult, error) {
	if safeFileName(payload.RunID) == "" {
		return formalProofHarnessResult{}, errors.New("invalid formal-proof run ID")
	}
	root, err := openOrchestrationProject(cfg, baseCWD)
	if err != nil {
		return formalProofHarnessResult{}, err
	}
	defer root.Close()
	projectDir := filepath.Clean(root.Name())
	notesPath := filepath.Join(".codex-bridge", "proof-notes", safeFileName(payload.RunID)+".md")
	result := formalProofHarnessResult{
		RunDir:     projectDir,
		ProjectDir: projectDir,
		NotesPath:  filepath.Join(projectDir, notesPath),
	}
	markerPath := formalProofPromptMarkerPath(payload)
	digest := formalProofPromptDigest(payload)
	marker, existed, err := readFormalProofPromptMarker(root, markerPath)
	if err != nil {
		return result, err
	}
	if existed && marker.Digest != digest {
		return result, errors.New("formal-proof prompt identity changed for the same run and prompt sequence")
	}
	notesExist, err := formalProofNotesExists(root, notesPath)
	if err != nil {
		return result, err
	}
	if !existed {
		marker = formalProofPromptMarker{SchemaVersion: "formal-proof-prompt-v1", Digest: digest, Initial: !notesExist}
		if err := writeFormalProofPromptMarker(root, markerPath, marker); err != nil {
			return result, err
		}
	}
	result.Created = !existed && marker.Initial
	result.Followup = !marker.Initial
	if !marker.Applied {
		decoded, err := decodeFormalProofHarnessFiles(cfg, payload.Files)
		if err != nil {
			return result, err
		}
		if err := materializeFormalProofProjectFiles(root, decoded, &result); err != nil {
			return result, err
		}
		result.Assistant = detectProofAssistantForTask(root.FS(), exactOrchestrationTaskPrompt(payload))
		if result.Assistant == "" {
			result.Assistant = "unknown"
		}
		if marker.Initial {
			if err := writeFormalProofNotes(root, notesPath, payload, result.Assistant, decoded); err != nil {
				return result, err
			}
		} else if err := appendFormalProofFollowup(root, notesPath, payload); err != nil {
			return result, err
		}
		marker.Applied = true
		if err := writeFormalProofPromptMarker(root, markerPath, marker); err != nil {
			return result, err
		}
	} else if !notesExist {
		return result, errors.New("formal-proof notes disappeared after prompt preparation")
	}
	result.Assistant = detectProofAssistantForTask(root.FS(), exactOrchestrationTaskPrompt(payload))
	if result.Assistant == "" {
		result.Assistant = "unknown"
	}
	result.Prompt = formalProofHarnessPrompt(payload.Prompt, result, result.Followup)
	if result.Created {
		result.BootstrapNote = fmt.Sprintf("Formal-proof notes created at %s. Source project and CLI working directory: %s.", result.NotesPath, projectDir)
	} else {
		result.BootstrapNote = fmt.Sprintf("Formal-proof project reused at %s. Latest request was appended to %s.", projectDir, result.NotesPath)
	}
	return result, nil
}

func exactOrchestrationTaskPrompt(payload protocol.OrchestrationStartPayload) string {
	if prompt := strings.TrimSpace(payload.TaskPrompt); prompt != "" {
		return prompt
	}
	return strings.TrimSpace(payload.Prompt)
}

func formalProofPromptMarkerPath(payload protocol.OrchestrationStartPayload) string {
	identity := strconv.FormatInt(payload.PromptSeq, 10)
	if payload.PromptSeq <= 0 {
		sum := sha256.Sum256([]byte(exactOrchestrationTaskPrompt(payload)))
		identity = "legacy-" + hex.EncodeToString(sum[:8])
	}
	return filepath.Join(".codex-bridge", "proof-prompts", safeFileName(payload.RunID), identity+".json")
}

func formalProofPromptDigest(payload protocol.OrchestrationStartPayload) string {
	h := sha256.New()
	_, _ = io.WriteString(h, strings.TrimSpace(payload.RunID)+"\n")
	_, _ = io.WriteString(h, strconv.FormatInt(payload.PromptSeq, 10)+"\n")
	_, _ = io.WriteString(h, exactOrchestrationTaskPrompt(payload)+"\n")
	return hex.EncodeToString(h.Sum(nil))
}

func readFormalProofPromptMarker(root *os.Root, path string) (formalProofPromptMarker, bool, error) {
	var marker formalProofPromptMarker
	raw, err := root.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return marker, false, nil
	}
	if err != nil {
		return marker, false, err
	}
	if err := json.Unmarshal(raw, &marker); err != nil || marker.SchemaVersion != "formal-proof-prompt-v1" || marker.Digest == "" {
		return marker, false, errors.New("formal-proof prompt marker is invalid")
	}
	return marker, true, nil
}

func writeFormalProofPromptMarker(root *os.Root, path string, marker formalProofPromptMarker) error {
	raw, err := json.Marshal(marker)
	if err != nil {
		return err
	}
	return writeRootFile(root, path, append(raw, '\n'), 0o600)
}

func openOrchestrationProject(cfg *config.Config, cwd string) (*os.Root, error) {
	workspace, directory, err := strictWorkspaceDirectory(cfg.Bridge.CWD, cwd)
	if err != nil {
		return nil, err
	}
	relative, err := filepath.Rel(workspace, directory)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(workspace)
	if err != nil {
		return nil, err
	}
	if relative == "." {
		return root, nil
	}
	defer root.Close()
	return root.OpenRoot(relative)
}

func formalProofNotesExists(root *os.Root, path string) (bool, error) {
	info, err := root.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.Mode().IsRegular() {
		return false, errors.New("formal-proof notes must be a regular file")
	}
	return true, nil
}

func decodeFormalProofHarnessFiles(cfg *config.Config, files []protocol.AttachmentPayload) ([]formalProofHarnessFile, error) {
	if len(files) == 0 {
		return nil, nil
	}
	if len(files) > 12 {
		return nil, errors.New("at most 12 files can be uploaded")
	}
	maxBytes := cfg.Hub.MaxAttachmentBytes
	if maxBytes <= 0 {
		maxBytes = 8 * 1024 * 1024
	}
	out := make([]formalProofHarnessFile, 0, len(files))
	for _, file := range files {
		if file.Size <= 0 || file.Size > maxBytes {
			return nil, fmt.Errorf("file %q is too large", file.Name)
		}
		raw, err := base64.StdEncoding.DecodeString(file.Data)
		if err != nil {
			return nil, fmt.Errorf("decode file %q: %w", file.Name, err)
		}
		if int64(len(raw)) > maxBytes {
			return nil, fmt.Errorf("file %q is too large", file.Name)
		}
		out = append(out, formalProofHarnessFile{Name: file.Name, MimeType: file.MimeType, Raw: raw})
	}
	return out, nil
}

func materializeFormalProofProjectFiles(root *os.Root, files []formalProofHarnessFile, result *formalProofHarnessResult) error {
	budget := formalProofArchiveBudget{remainingEntries: formalProofArchiveEntries, remainingBytes: formalProofArchiveTotalBytes}
	for i, file := range files {
		name := safeOrchestrationUploadName(file.Name)
		if name == "" {
			name = fmt.Sprintf("upload-%02d.bin", i+1)
		}
		switch {
		case formalProofLooksLikeZip(file):
			entries, err := extractFormalProofZip(root, file.Raw, &budget)
			if err != nil {
				return fmt.Errorf("extract zip %q: %w", file.Name, err)
			}
			result.Extracted = append(result.Extracted, entries...)
		case formalProofLooksLikeTarGz(file):
			entries, err := extractFormalProofTar(root, file.Raw, true, &budget)
			if err != nil {
				return fmt.Errorf("extract tar.gz %q: %w", file.Name, err)
			}
			result.Extracted = append(result.Extracted, entries...)
		case formalProofLooksLikeTar(file):
			entries, err := extractFormalProofTar(root, file.Raw, false, &budget)
			if err != nil {
				return fmt.Errorf("extract tar %q: %w", file.Name, err)
			}
			result.Extracted = append(result.Extracted, entries...)
		default:
			target, err := reusableFormalProofProjectPath(root, name, file.Raw)
			if err != nil {
				return fmt.Errorf("choose project path for %q: %w", file.Name, err)
			}
			if err := copyFormalProofProjectFile(root, target, bytes.NewReader(file.Raw)); err != nil {
				return fmt.Errorf("write project file %q: %w", file.Name, err)
			}
			result.Copied = append(result.Copied, filepath.ToSlash(target))
		}
	}
	sort.Strings(result.Copied)
	sort.Strings(result.Extracted)
	return nil
}

func reusableFormalProofProjectPath(root *os.Root, name string, raw []byte) (string, error) {
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 1; ; i++ {
		candidateName := name
		if i > 1 {
			candidateName = fmt.Sprintf("%s-%d%s", stem, i, ext)
		}
		info, err := root.Stat(candidateName)
		if errors.Is(err, os.ErrNotExist) {
			return candidateName, nil
		}
		if err != nil {
			return "", err
		}
		if info.Mode().IsRegular() && info.Size() == int64(len(raw)) {
			existing, err := root.ReadFile(candidateName)
			if err != nil {
				return "", err
			}
			if bytes.Equal(existing, raw) {
				return candidateName, nil
			}
		}
	}
}

func formalProofLooksLikeZip(file formalProofHarnessFile) bool {
	lower := strings.ToLower(file.Name + " " + file.MimeType)
	return strings.Contains(lower, ".zip") || strings.Contains(lower, "application/zip") ||
		bytes.HasPrefix(file.Raw, []byte("PK\x03\x04"))
}

func formalProofLooksLikeTarGz(file formalProofHarnessFile) bool {
	lower := strings.ToLower(file.Name + " " + file.MimeType)
	return strings.HasSuffix(strings.ToLower(file.Name), ".tar.gz") || strings.HasSuffix(strings.ToLower(file.Name), ".tgz") ||
		strings.Contains(lower, "gzip") || bytes.HasPrefix(file.Raw, []byte{0x1f, 0x8b})
}

func formalProofLooksLikeTar(file formalProofHarnessFile) bool {
	lower := strings.ToLower(file.Name + " " + file.MimeType)
	return strings.HasSuffix(strings.ToLower(file.Name), ".tar") || strings.Contains(lower, "application/x-tar")
}

type formalProofArchiveBudget struct {
	remainingEntries int
	remainingBytes   uint64
}

func (b *formalProofArchiveBudget) reserve(size uint64) error {
	if b.remainingEntries == 0 || size > b.remainingBytes || size > formalProofArchiveFileBytes {
		return errors.New("formal-proof archive exceeds extraction limits")
	}
	b.remainingEntries--
	b.remainingBytes -= size
	return nil
}

func extractFormalProofZip(root *os.Root, raw []byte, budget *formalProofArchiveBudget) ([]string, error) {
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, err
	}
	for _, item := range reader.File {
		if err := budget.reserve(item.UncompressedSize64); err != nil {
			return nil, err
		}
	}
	var entries []string
	for _, item := range reader.File {
		isDir := item.FileInfo().IsDir()
		target, err := formalProofArchivePath(item.Name, isDir)
		if err != nil {
			return nil, err
		}
		if isDir {
			if err := validateFormalProofArchiveDirectory(root, target); err != nil {
				return nil, err
			}
			if err := root.MkdirAll(target, 0o700); err != nil {
				return nil, err
			}
			continue
		}
		src, err := item.Open()
		if err != nil {
			return nil, err
		}
		err = copyFormalProofProjectFile(root, target, src)
		_ = src.Close()
		if err != nil {
			return nil, err
		}
		entries = append(entries, filepath.ToSlash(target))
	}
	sort.Strings(entries)
	return entries, nil
}

func extractFormalProofTar(root *os.Root, raw []byte, gz bool, budget *formalProofArchiveBudget) ([]string, error) {
	var reader io.Reader = bytes.NewReader(raw)
	if gz {
		gzr, err := gzip.NewReader(reader)
		if err != nil {
			return nil, err
		}
		defer gzr.Close()
		reader = gzr
	}
	// Extended headers and skipped entries also consume decompression work.
	bounded := &io.LimitedReader{R: reader, N: int64(budget.remainingBytes) + formalProofTarMetadataBytes + 1}
	tr := tar.NewReader(bounded)
	var entries []string
	for {
		header, err := tr.Next()
		if bounded.N == 0 {
			return nil, errors.New("formal-proof tar exceeds expanded stream limit")
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if err := budget.reserve(uint64(header.Size)); err != nil {
			return nil, err
		}
		target, err := formalProofArchivePath(header.Name, header.Typeflag == tar.TypeDir)
		if err != nil {
			return nil, err
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if err := validateFormalProofArchiveDirectory(root, target); err != nil {
				return nil, err
			}
			if err := root.MkdirAll(target, 0o700); err != nil {
				return nil, err
			}
		case tar.TypeReg, tar.TypeRegA:
			if err := copyFormalProofProjectFile(root, target, tr); err != nil {
				return nil, err
			}
			entries = append(entries, filepath.ToSlash(target))
		default:
			// Skip symlinks, devices, and other special entries so archives
			// cannot escape the project root or affect host state.
		}
	}
	sort.Strings(entries)
	return entries, nil
}

func formalProofArchivePath(name string, isDir bool) (string, error) {
	clean := filepath.Clean(strings.TrimSpace(name))
	if (!isDir && clean == ".") || !filepath.IsLocal(clean) {
		return "", fmt.Errorf("unsafe archive path %q", name)
	}
	for _, part := range strings.Split(clean, string(filepath.Separator)) {
		switch strings.ToLower(part) {
		case ".git", ".codex-bridge", ".codex", ".claude":
			return "", fmt.Errorf("archive path %q enters project control state", name)
		}
	}
	return clean, nil
}

func validateFormalProofArchiveDirectory(root *os.Root, directory string) error {
	for current := directory; current != "."; current = filepath.Dir(current) {
		info, err := root.Lstat(current)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("archive destination %q is not an ordinary directory", current)
		}
	}
	return nil
}

func copyFormalProofProjectFile(root *os.Root, path string, src io.Reader) error {
	if err := validateFormalProofArchiveDirectory(root, filepath.Dir(path)); err != nil {
		return err
	}
	mode := os.FileMode(0o600)
	info, err := root.Lstat(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err == nil && info.Mode().IsRegular() {
		mode = info.Mode().Perm()
	}
	return copyRootFile(root, path, src, mode)
}

func writeFormalProofNotes(root *os.Root, path string, payload protocol.OrchestrationStartPayload, assistant string, files []formalProofHarnessFile) error {
	var b strings.Builder
	b.WriteString("# Formal Proof Notes\n\n")
	b.WriteString("这是一份轻量、持续更新的证明任务记录。只记录跨轮次真正有用的信息，不需要维护额外状态文件或运行生成的检查脚本。\n\n")
	b.WriteString("## 原始任务\n\n```text\n")
	b.WriteString(exactOrchestrationTaskPrompt(payload))
	b.WriteString("\n```\n\n")
	b.WriteString("## 工作区\n\n- 项目目录：`project/`\n- 检测到的证明系统：`")
	b.WriteString(assistant)
	b.WriteString("`\n- 上传输入：")
	if len(files) == 0 {
		b.WriteString("无\n")
	} else {
		b.WriteByte('\n')
		for _, file := range files {
			b.WriteString("  - `")
			b.WriteString(strings.TrimSpace(file.Name))
			b.WriteString("` (")
			b.WriteString(strconv.Itoa(len(file.Raw)))
			b.WriteString(" bytes)\n")
		}
	}
	b.WriteString("\n## 目标与未解决义务\n\n- 第一轮从原始任务和 `project/` 中识别不得弱化的目标 theorem、lemma、fact 或 termination obligation。\n")
	b.WriteString("- 在这里保留当前目标、剩余 goal、关键前提和阻塞点。\n\n")
	b.WriteString("## 验证证据\n\n- 记录实际运行的 proof assistant 构建、目标检查和依赖/可信性审计命令及结果。\n")
	b.WriteString("- 构建通过不等于完整证明；含 `sorry`、`admit`、新增公理、oracle、弱化陈述或剩余 goal 时必须明确标记。\n\n")
	b.WriteString("## 关键决策\n\n- 仅在目标、语义、证明策略或验收标准发生重要变化时追加说明。\n\n")
	b.WriteString("## 后续请求\n\n")
	b.WriteString(formatFormalProofFollowupBlock(0, nil))
	b.WriteByte('\n')
	if err := writeRootFile(root, path, []byte(b.String()), 0o600); err != nil {
		return fmt.Errorf("write formal-proof notes %q: %w", path, err)
	}
	return nil
}

func appendFormalProofFollowup(root *os.Root, path string, payload protocol.OrchestrationStartPayload) error {
	raw, err := root.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read formal-proof notes for follow-up: %w", err)
	}
	notes, total, followups := parseFormalProofFollowups(string(raw))
	seq := payload.PromptSeq
	if seq <= 0 {
		seq = int64(total + 1)
	}
	sequence := strconv.FormatInt(seq, 10)
	for _, followup := range followups {
		if followup.Sequence == sequence {
			return nil
		}
	}
	followups = append(followups, formalProofFollowup{
		Sequence: sequence,
		Prompt:   trimForPrompt(exactOrchestrationTaskPrompt(payload), formalProofFollowupPromptLimit),
	})
	total++
	if len(followups) > formalProofFollowupWindow {
		followups = followups[len(followups)-formalProofFollowupWindow:]
	}
	updated := replaceFormalProofFollowupBlock(notes, formatFormalProofFollowupBlock(total, followups))
	if err := writeRootFile(root, path, []byte(updated), 0o600); err != nil {
		return fmt.Errorf("rewrite formal-proof follow-ups: %w", err)
	}
	return nil
}

func parseFormalProofFollowups(notes string) (string, int, []formalProofFollowup) {
	start := strings.Index(notes, formalProofFollowupStart)
	end := strings.Index(notes, formalProofFollowupEnd)
	if start >= 0 && end > start {
		block := notes[start : end+len(formalProofFollowupEnd)]
		total := parseFormalProofFollowupTotal(block)
		return notes, total, parseFormalProofFollowupEntries(block)
	}

	heading := strings.Index(notes, "## 后续请求")
	if heading < 0 {
		return notes, 0, nil
	}
	prefix := notes[:heading]
	section := notes[heading:]
	followups := parseFormalProofFollowupEntries(section)
	section = formalProofFollowupPattern.ReplaceAllString(section, "")
	section = strings.Replace(section, "\n\n- 暂无。", "", 1)
	return prefix + section, len(followups), followups
}

func parseFormalProofFollowupTotal(block string) int {
	const prefix = "- 后续请求总数："
	for _, line := range strings.Split(block, "\n") {
		if strings.HasPrefix(line, prefix) {
			value, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, prefix)))
			if err == nil && value >= 0 {
				return value
			}
		}
	}
	return len(parseFormalProofFollowupEntries(block))
}

func parseFormalProofFollowupEntries(block string) []formalProofFollowup {
	matches := formalProofFollowupPattern.FindAllStringSubmatch(block, -1)
	out := make([]formalProofFollowup, 0, len(matches))
	for _, match := range matches {
		out = append(out, formalProofFollowup{Sequence: match[1], Prompt: match[2]})
	}
	return out
}

func replaceFormalProofFollowupBlock(notes, block string) string {
	start := strings.Index(notes, formalProofFollowupStart)
	end := strings.Index(notes, formalProofFollowupEnd)
	if start >= 0 && end > start {
		end += len(formalProofFollowupEnd)
		return notes[:start] + block + notes[end:]
	}
	heading := strings.Index(notes, "## 后续请求")
	if heading < 0 {
		return strings.TrimRight(notes, "\n") + "\n\n## 后续请求\n\n" + block + "\n"
	}
	headingEnd := strings.IndexByte(notes[heading:], '\n')
	if headingEnd < 0 {
		return notes + "\n\n" + block + "\n"
	}
	headingEnd += heading + 1
	return notes[:headingEnd] + "\n" + block + notes[headingEnd:]
}

func formatFormalProofFollowupBlock(total int, followups []formalProofFollowup) string {
	var b strings.Builder
	b.WriteString(formalProofFollowupStart)
	b.WriteString("\n- 后续请求总数：")
	b.WriteString(strconv.Itoa(total))
	b.WriteString("\n- 已压缩较早请求：")
	b.WriteString(strconv.Itoa(max(0, total-len(followups))))
	b.WriteByte('\n')
	if len(followups) == 0 {
		b.WriteString("- 暂无。\n")
	}
	for _, followup := range followups {
		prompt := strings.ReplaceAll(followup.Prompt, "```", "``\u200b`")
		b.WriteString("\n### 请求 ")
		b.WriteString(followup.Sequence)
		b.WriteString("\n\n```text\n")
		b.WriteString(prompt)
		b.WriteString("\n```\n")
	}
	b.WriteString(formalProofFollowupEnd)
	return b.String()
}

func detectProofAssistantForTask(project fs.FS, prompt string) string {
	var hasThy, hasCoq, hasLean, hasLake bool
	_ = fs.WalkDir(project, ".", func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := strings.ToLower(d.Name())
		switch {
		case name == "root" || strings.HasSuffix(name, ".thy"):
			hasThy = true
		case name == "_coqproject" || strings.HasSuffix(name, ".v"):
			hasCoq = true
		case name == "lakefile.lean" || name == "lakefile.toml":
			hasLake = true
			hasLean = true
		case strings.HasSuffix(name, ".lean"):
			hasLean = true
		}
		return nil
	})
	lowerPrompt := strings.ToLower(prompt)
	if strings.Contains(lowerPrompt, "coq") || strings.Contains(lowerPrompt, "rocq") {
		return "coq"
	}
	if strings.Contains(lowerPrompt, "lean") {
		return "lean4"
	}
	if strings.Contains(lowerPrompt, "isabelle") {
		return "isabelle"
	}
	switch {
	case hasCoq:
		return "coq"
	case hasThy:
		return "isabelle"
	case hasLake || hasLean:
		return "lean4"
	default:
		return "unknown"
	}
}

func formalProofHarnessPrompt(original string, result formalProofHarnessResult, resumed bool) string {
	var b strings.Builder
	b.WriteString(strings.TrimSpace(original))
	b.WriteString("\n\nFormal-proof workspace:\n")
	b.WriteString("- CLI working directory and source project: ")
	b.WriteString(result.RunDir)
	b.WriteByte('\n')
	b.WriteString("- Persistent notes: ")
	b.WriteString(result.NotesPath)
	b.WriteByte('\n')
	b.WriteString("- Detected proof assistant: ")
	b.WriteString(result.Assistant)
	b.WriteByte('\n')
	if resumed {
		b.WriteString("- This is a follow-up in the same project directory. Continue from the existing sources and notes.\n")
	} else {
		b.WriteString("- The workspace was prepared before the first scheduled CLI turn and does not consume a turn.\n")
	}
	b.WriteString("\nWork directly in the selected project directory. Read the persistent notes for durable task context, and update them only with material target, obligation, command evidence, blocker, or decision changes that a later worker needs. Run the project-appropriate proof assistant commands directly; no generated harness script or metadata synchronization is required.\n")
	return b.String()
}
