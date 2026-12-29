package bridge

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/tencent/codex-bridge/internal/config"
	"mvdan.cc/sh/v3/syntax"
)

// Register a process-local Bash hook without changing the approval policy or
// writing to the operator's Claude settings. The normal CLI still runs the tool.
func configureClaudeProofWorker(cmd *exec.Cmd, cfg *config.Config, cwd, profile string) (func(), error) {
	if proofCompileLimit(cfg, profile) > 0 {
		exe, err := os.Executable()
		if err != nil {
			return nil, err
		}
		hook := map[string]string{"type": "command", "command": proofShellQuote(exe) + " proof-pipeline-hook"}
		matcher := map[string]any{"matcher": "Bash", "hooks": []any{hook}}
		settings, err := json.Marshal(map[string]any{"hooks": map[string]any{"PreToolUse": []any{matcher}}})
		if err != nil {
			return nil, err
		}
		cmd.Args = append([]string{cmd.Args[0], "--settings", string(settings)}, cmd.Args[1:]...)
	}
	return configureProofWorker(cmd, cfg, cwd, profile)
}

// RunProofPipelineHook never executes shell input and never returns a permission
// decision. Preserve the original description, time limit and any future fields.
func RunProofPipelineHook(in io.Reader, out io.Writer) error {
	var event struct {
		Event string                     `json:"hook_event_name"`
		Tool  string                     `json:"tool_name"`
		Input map[string]json.RawMessage `json:"tool_input"`
	}
	var line string
	enc := json.NewEncoder(out)
	if json.NewDecoder(io.LimitReader(in, 2<<20)).Decode(&event) != nil || event.Event != "PreToolUse" || event.Tool != "Bash" || json.Unmarshal(event.Input["command"], &line) != nil {
		return enc.Encode(struct{}{})
	}
	updated := proofPipelineCommand(line)
	if updated == line {
		return enc.Encode(struct{}{})
	}
	event.Input["command"], _ = json.Marshal(updated)
	return enc.Encode(map[string]any{"hookSpecificOutput": map[string]any{"hookEventName": "PreToolUse", "updatedInput": event.Input}})
}

var proofStatusPrint = regexp.MustCompile(`^echo[ \t]+(?:"(?:[a-zA-Z0-9_-]+[:=] ?)?(?:\$\?|\$\{PIPESTATUS\[0\]\})"|(?:[a-zA-Z0-9_-]+[:=] ?)?(?:\$\?|\$\{PIPESTATUS\[0\]\}))$`)

// Only replace simple, top-level proof commands. A global pipefail would
// change unrelated searches, shell startup scripts and build recipes.
func proofPipelineCommand(line string) string {
	if len(line) > 256<<10 || (!strings.Contains(line, "|") && !strings.Contains(line, "echo")) {
		return line
	}
	f, err := syntax.NewParser().Parse(strings.NewReader(line), "")
	if err != nil {
		return line
	}
	var out strings.Builder
	var offset uint
	for i := 0; i < len(f.Stmts); i++ {
		stmt := f.Stmts[i]
		if stmt.Negated || stmt.Background || stmt.Coprocess {
			continue
		}
		// Keep cd in the parent shell. Do not rewrite OR lists, conditionals
		// or compound commands that may be handling an error deliberately.
		if b, ok := stmt.Cmd.(*syntax.BinaryCmd); ok && b.Op == syntax.AndStmt {
			cd, ok := b.X.Cmd.(*syntax.CallExpr)
			if !ok || len(cd.Args) == 0 || cd.Args[0].Lit() != "cd" || b.X.Negated {
				continue
			}
			stmt = b.Y
		}
		start, stop := stmt.Pos().Offset(), statementEnd(stmt)
		if strings.Contains(line[start:stop], "<<") {
			continue
		}
		var report string
		if i+1 < len(f.Stmts) {
			next := f.Stmts[i+1]
			tail := strings.TrimSpace(line[next.Pos().Offset():statementEnd(next)])
			if !next.Background && !next.Coprocess && (proofStatusPrint.MatchString(tail) || tail == "echo DONE" || tail == "echo OK") {
				report = strings.TrimSpace(strings.TrimPrefix(tail, "echo"))
			}
		}
		if !proofPipeline(stmt, report != "") {
			continue
		}
		// Leave explicit status handling to the caller. In particular, a
		// subshell would replace a following PIPESTATUS array with one element.
		if report == "" && i+1 < len(f.Stmts) {
			continue
		}
		out.WriteString(line[offset:start])
		out.WriteString("(\n")
		// Preserve the caller's errexit and pipefail before follow-up
		// statements. At the end, collect the status even under set -e.
		if i+1 == len(f.Stmts) || (report != "" && i+2 == len(f.Stmts)) {
			out.WriteString("set +e\nset -o pipefail\n")
		}
		out.WriteString(line[start:stop])
		// Capture both statuses immediately. A failed grep (1) must not
		// conceal a compiler timeout (124). Preserve downstream failures
		// when the compiler was successful.
		out.WriteString(`
__proofbuddy_rc=$? __proofbuddy_first=${PIPESTATUS[0]:-$?}
if [ "$__proofbuddy_first" != 0 ]; then __proofbuddy_rc=$__proofbuddy_first; fi
`)
		if report != "" {
			i++
			stop = statementEnd(f.Stmts[i])
			if report == "DONE" || report == "OK" {
				out.WriteString("if [ \"$__proofbuddy_rc\" = 0 ]; then echo " + report + "; fi\n")
			} else {
				// Only the literal label of the recognized echo is copied.
				label, _, _ := strings.Cut(strings.Trim(report, "\""), "$")
				status := "$__proofbuddy_rc"
				if strings.Contains(report, "PIPESTATUS") {
					status = "$__proofbuddy_first"
				}
				out.WriteString("printf '%s\\n' \"" + label + status + "\"\n")
			}
		}
		out.WriteString(`if [ "$__proofbuddy_rc" = 124 ]; then
  printf '%s\n' '[ProofBuddy] Exit 124. Check for a timeout and revise the proof before retrying.' >&2
elif [ "$__proofbuddy_rc" != 0 ]; then
  printf '[ProofBuddy] Proof command failed (exit %s).\n' "$__proofbuddy_rc" >&2
fi
`)
		// A later statement may use the echo's own status for cleanup.
		// Only propagate the proof failure when it is the final result.
		if i+1 == len(f.Stmts) {
			out.WriteString("exit \"$__proofbuddy_rc\"\n")
		}
		out.WriteString(")")
		offset = stop
	}
	if offset == 0 {
		return line
	}
	out.WriteString(line[offset:])
	return out.String()
}

// Keep the original statement separator outside the replacement.
func statementEnd(stmt *syntax.Stmt) uint {
	if stmt.Semicolon.IsValid() {
		return stmt.Semicolon.Offset()
	}
	return stmt.End().Offset()
}

func proofPipeline(stmt *syntax.Stmt, filteredOrReported bool) bool {
	for stmt != nil && !stmt.Negated && !stmt.Background && !stmt.Coprocess {
		switch cmd := stmt.Cmd.(type) {
		case *syntax.TimeClause:
			stmt = cmd.Stmt
		case *syntax.BinaryCmd:
			if cmd.Op != syntax.Pipe && cmd.Op != syntax.PipeAll {
				return false
			}
			sink, ok := cmd.Y.Cmd.(*syntax.CallExpr)
			if !ok || len(sink.Args) == 0 {
				return false
			}
			switch filepath.Base(sink.Args[0].Lit()) {
			case "head", "tail", "tee", "cat", "grep":
			default:
				return false
			}
			filteredOrReported = true
			stmt = cmd.X
		case *syntax.CallExpr:
			if !filteredOrReported || len(cmd.Args) == 0 {
				return false
			}
			args := cmd.Args
			if filepath.Base(args[0].Lit()) == "timeout" {
				fields := make([]string, len(args)-1)
				for i, w := range args[1:] {
					fields[i] = w.Lit()
				}
				_, n, ok := parseTimeoutInvocation(fields)
				if !ok || n >= len(fields) {
					return false
				}
				args = args[n+1:]
			}
			switch filepath.Base(args[0].Lit()) {
			case "coqc", "make":
				return true
			case "lean":
				for _, arg := range args[1:] {
					switch arg.Lit() {
					case "--server", "--worker", "--run":
						return false
					}
				}
				return true
			case "rocq":
				return len(args) > 1 && args[1].Lit() == "compile"
			case "lake":
				return len(args) > 1 && args[1].Lit() == "build"
			}
			return false
		default:
			return false
		}
	}
	return false
}
