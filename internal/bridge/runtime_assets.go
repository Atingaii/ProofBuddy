package bridge

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

type nativeRuntimeAssets struct {
	Revision int64
	Skills   string
	Context  string
	MCP      []acpMCPServer
}

type acpMCPServer struct {
	Type    string         `json:"type"`
	Name    string         `json:"name"`
	URL     string         `json:"url"`
	Headers []acpMCPHeader `json:"headers"`
}

type acpMCPHeader struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

func runtimeAssetsRoot(cfg *config.Config) string {
	machineFile := expandHome(cfg.Bridge.MachineIDFile)
	key := sha256.Sum256([]byte(cfg.Bridge.HubURL + "\x00" + machineFile))
	return filepath.Join(filepath.Dir(machineFile), "runtime-assets", hex.EncodeToString(key[:]))
}

func readRuntimeAssets(root string) (protocol.RuntimeAssetsSyncPayload, error) {
	var saved protocol.RuntimeAssetsSyncPayload
	data, err := os.ReadFile(filepath.Join(root, "active.json"))
	if errors.Is(err, os.ErrNotExist) {
		return saved, nil
	}
	if err != nil || json.Unmarshal(data, &saved) != nil || saved.Revision < 1 || saved.Digest != saved.Assets.Digest() || saved.Assets.Validate() != nil {
		return protocol.RuntimeAssetsSyncPayload{}, errors.New("local runtime asset manifest could not be read")
	}
	return saved, nil
}

func applyRuntimeAssets(cfg *config.Config, requested protocol.RuntimeAssetsSyncPayload) error {
	if requested.Revision < 1 || requested.Assets.Digest() != requested.Digest || requested.Assets.Validate() != nil {
		return errors.New("runtime asset revision or digest is invalid")
	}
	if _, err := runtimeMCPServers(requested.Assets); err != nil {
		return err
	}
	root := runtimeAssetsRoot(cfg)
	saved, err := readRuntimeAssets(root)
	if err != nil {
		return err
	}
	if requested.Revision < saved.Revision || (requested.Revision == saved.Revision && requested.Digest != saved.Digest) {
		return errors.New("runtime asset revision is older than the local manifest")
	}
	if requested.Revision == saved.Revision && requested.Digest == saved.Digest {
		return nil
	}
	for _, skill := range requested.Assets.Skills {
		file := filepath.Join(root, requested.Digest, "skills", skill.ID, "SKILL.md")
		if err := atomicWrite(file, []byte(skill.Markdown), 0o600); err != nil {
			return errors.New("managed skill files could not be saved")
		}
	}
	data, err := json.Marshal(requested)
	if err != nil || atomicWrite(filepath.Join(root, "active.json"), data, 0o600) != nil {
		return errors.New("runtime asset manifest could not be activated")
	}
	return nil
}

func loadNativeRuntimeAssets(cfg *config.Config) (nativeRuntimeAssets, error) {
	root := runtimeAssetsRoot(cfg)
	saved, err := readRuntimeAssets(root)
	if err != nil {
		return nativeRuntimeAssets{}, err
	}
	out := nativeRuntimeAssets{Revision: saved.Revision}
	if saved.Revision > 0 {
		out.Context = runtimeAssetContext(saved)
	}
	if len(saved.Assets.Skills) > 0 {
		out.Skills = filepath.Join(root, saved.Digest, "skills")
	}
	out.MCP, err = runtimeMCPServers(saved.Assets)
	return out, err
}

func runtimeAssetContext(saved protocol.RuntimeAssetsSyncPayload) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Current ProofBuddy managed runtime configuration, revision %d. Earlier managed inventories in this conversation are historical.\n", saved.Revision)
	if len(saved.Assets.Skills) == 0 {
		b.WriteString("There are no currently managed skills.\n")
	} else {
		b.WriteString("Use the native skill tool to load the current content when relevant:\n")
		for _, skill := range saved.Assets.Skills {
			description, _ := skill.Description()
			runes := []rune(description)
			if len(runes) > 240 {
				description = string(runes[:240])
			}
			fmt.Fprintf(&b, "- `%s`: %s\n", skill.ID, description)
		}
	}
	return b.String()
}

func runtimeMCPServers(assets protocol.RuntimeAssets) ([]acpMCPServer, error) {
	servers := make([]acpMCPServer, 0, len(assets.MCPServers))
	for _, item := range assets.MCPServers {
		server := acpMCPServer{Type: "http", Name: "proofbuddy-" + item.ID, URL: item.URL, Headers: []acpMCPHeader{}}
		if item.BearerEnv != "" {
			if os.Getenv(item.BearerEnv+"_URL") != item.URL {
				return nil, errors.New("the machine-local MCP credential is not bound to this endpoint")
			}
			value := os.Getenv(item.BearerEnv)
			if value == "" || !validRuntimeMCPToken(value) {
				return nil, errors.New("a machine-local MCP credential reference is missing or invalid")
			}
			server.Headers = append(server.Headers, acpMCPHeader{Name: "Authorization", Value: "Bearer " + value})
		}
		servers = append(servers, server)
	}
	return servers, nil
}

func validRuntimeMCPToken(value string) bool {
	if len(value) > 4096 {
		return false
	}
	for _, c := range value {
		if c < 33 || c > 126 {
			return false
		}
	}
	return true
}
