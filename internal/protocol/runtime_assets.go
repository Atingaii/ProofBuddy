package protocol

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
)

const (
	RuntimeAssetSyncVersion = 1
	TypeRuntimeAssetsSync   = "runtime_assets_sync"
	TypeRuntimeAssetsAck    = "runtime_assets_ack"
)

type RuntimeAssets struct {
	MCPServers []RuntimeMCPServer `json:"mcpServers"`
	Skills     []RuntimeSkill     `json:"skills"`
}

type RuntimeMCPServer struct {
	ID        string `json:"id"`
	URL       string `json:"url"`
	BearerEnv string `json:"bearerEnv,omitempty"`
}

type RuntimeSkill struct {
	ID       string `json:"id"`
	Markdown string `json:"markdown"`
}

type RuntimeAssetsSyncPayload struct {
	Revision int64         `json:"revision"`
	Digest   string        `json:"digest"`
	Assets   RuntimeAssets `json:"assets"`
}

type RuntimeAssetsAckPayload struct {
	Revision int64  `json:"revision"`
	Digest   string `json:"digest"`
	Error    string `json:"error,omitempty"`
}

var runtimeAssetID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
var runtimeAssetBearerEnv = regexp.MustCompile(`^PROOFBUDDY_MCP_[A-Z0-9_]{1,48}$`)

func (assets RuntimeAssets) Validate() error {
	if len(assets.MCPServers) > 24 || len(assets.Skills) > 24 {
		return errors.New("at most 24 MCP servers and 24 skills can be synchronized")
	}
	serverIDs := map[string]bool{}
	for _, server := range assets.MCPServers {
		if !validRuntimeAssetID(server.ID) || serverIDs[server.ID] {
			return errors.New("MCP server identifiers must be unique lowercase names")
		}
		if !validRuntimeAssetURL(server.URL) {
			return errors.New("MCP server requires a credential-free HTTPS URL or a local HTTP URL")
		}
		if server.BearerEnv != "" && !runtimeAssetBearerEnv.MatchString(server.BearerEnv) {
			return errors.New("MCP credentials must reference a PROOFBUDDY_MCP_ environment variable")
		}
		serverIDs[server.ID] = true
	}
	skillIDs := map[string]bool{}
	total := 0
	for _, skill := range assets.Skills {
		if !validRuntimeAssetID(skill.ID) || skillIDs[skill.ID] {
			return errors.New("skill identifiers must be unique lowercase names")
		}
		markdown := strings.TrimSpace(skill.Markdown)
		if len(markdown) == 0 || len(skill.Markdown) > 32*1024 || strings.ContainsRune(markdown, 0) {
			return errors.New("each skill must contain Markdown under 32 KiB")
		}
		if _, ok := skill.Description(); !ok {
			return errors.New("each skill needs Markdown front matter with a name and description")
		}
		total += len(skill.Markdown)
		skillIDs[skill.ID] = true
	}
	if total > 256*1024 {
		return errors.New("the skill bundle exceeds 256 KiB")
	}
	return nil
}

func (skill RuntimeSkill) Description() (string, bool) {
	text := strings.ReplaceAll(skill.Markdown, "\r\n", "\n")
	front, found := strings.CutPrefix(text, "---\n")
	if !found {
		return "", false
	}
	header, body, found := strings.Cut(front, "\n---\n")
	if !found || strings.TrimSpace(body) == "" {
		return "", false
	}
	var data struct {
		Name        string `yaml:"name"`
		Description string `yaml:"description"`
	}
	if yaml.Unmarshal([]byte(header), &data) != nil || strings.TrimSpace(data.Name) == "" || strings.TrimSpace(data.Description) == "" {
		return "", false
	}
	return strings.Join(strings.Fields(data.Description), " "), true
}

func validRuntimeAssetID(id string) bool {
	return runtimeAssetID.MatchString(id) && id != "proofbridge" && id != "proofbuddy"
}

func validRuntimeAssetURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || parsed.User != nil || parsed.Hostname() == "" || parsed.Fragment != "" || parsed.RawQuery != "" || strings.TrimSpace(raw) != raw {
		return false
	}
	if parsed.Scheme == "https" {
		return true
	}
	host := parsed.Hostname()
	return parsed.Scheme == "http" && (host == "localhost" || net.ParseIP(host).IsLoopback())
}

func (assets RuntimeAssets) Digest() string {
	data, _ := json.Marshal(assets)
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}
