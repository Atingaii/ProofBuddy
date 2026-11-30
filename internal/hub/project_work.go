package hub

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

type projectWorkResponse struct {
	Project                 store.Project              `json:"project"`
	Requirements            []store.Requirement        `json:"requirements"`
	Tasks                   []store.ProjectTask        `json:"tasks"`
	NextRequirementBeforeID string                     `json:"nextRequirementBeforeId"`
	NextTaskBeforeID        string                     `json:"nextTaskBeforeId"`
	CurrentRequirement      *store.RequirementRevision `json:"currentRequirement,omitempty"`
}

const projectTextLimit = 32 * 1024

func (s *Server) handleListProjects(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListProjects(r.Context(), uid, r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.Project) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"projects": items, "nextBeforeId": cursor})
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		AgentID     string `json:"agentId"`
		CWD         string `json:"cwd"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.Name, input.AgentID, input.CWD = strings.TrimSpace(input.Name), strings.TrimSpace(input.AgentID), strings.TrimSpace(input.CWD)
	if !projectTitleValid(input.Name) || len(input.Description) > projectTextLimit || input.AgentID == "" || len(input.CWD) > 4096 || strings.ContainsRune(input.CWD, 0) || !filepath.IsAbs(input.CWD) || filepath.Clean(input.CWD) != input.CWD {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_PROJECT", "a name, selected machine and reported absolute project directory are required")
		return
	}
	p, err := s.store.CreateProject(r.Context(), uid, store.Project{Name: input.Name, Description: strings.TrimSpace(input.Description), AgentID: input.AgentID, CWD: input.CWD})
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusCreated, map[string]any{"project": p})
}

func (s *Server) handleGetProject(w http.ResponseWriter, r *http.Request, uid string) {
	q := r.URL.Query()
	view, err := s.projectWorkView(r.Context(), uid, r.PathValue("projectID"), q.Get("requirementBeforeId"), q.Get("taskBeforeId"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, view)
}

func (s *Server) projectWorkView(ctx context.Context, uid, projectID, requirementBeforeID, taskBeforeID string) (projectWorkResponse, error) {
	project, requirements, tasks, err := s.store.ProjectWork(ctx, uid, projectID, requirementBeforeID, taskBeforeID)
	if err != nil {
		return projectWorkResponse{}, err
	}
	requirements, requirementCursor := projectWorkPage(requirements, func(item store.Requirement) string { return item.ID })
	tasks, taskCursor := projectWorkPage(tasks, func(item store.ProjectTask) string { return item.ID })
	return projectWorkResponse{Project: project, Requirements: requirements, Tasks: tasks, NextRequirementBeforeID: requirementCursor, NextTaskBeforeID: taskCursor}, nil
}

func (s *Server) handleArchiveProject(w http.ResponseWriter, r *http.Request, uid string) {
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	p, err := s.store.ArchiveProject(r.Context(), uid, r.PathValue("projectID"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"project": p})
}

func (s *Server) handleCreateRequirement(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		Title         string `json:"title"`
		Specification string `json:"specification"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.Title, input.Specification = strings.TrimSpace(input.Title), strings.TrimSpace(input.Specification)
	if !projectTitleValid(input.Title) || input.Specification == "" || len(input.Specification) > projectTextLimit {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_REQUIREMENT", "a title and a specification are required")
		return
	}
	requirement, revision, err := s.store.CreateRequirement(r.Context(), uid, r.PathValue("projectID"), input.Title, input.Specification)
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusCreated, map[string]any{"requirement": requirement, "revision": revision})
}

func (s *Server) handleGetRequirement(w http.ResponseWriter, r *http.Request, uid string) {
	before := 0
	if raw := r.URL.Query().Get("beforeVersion"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			serverutil.WriteError(w, http.StatusBadRequest, "BAD_CURSOR", "beforeVersion must be a positive integer")
			return
		}
		before = n
	}
	requirement, revisions, err := s.store.RequirementHistory(r.Context(), uid, r.PathValue("projectID"), r.PathValue("requirementID"), before)
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	revisions, cursor := projectWorkPage(revisions, func(revision store.RequirementRevision) int { return revision.Version })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"requirement": requirement, "revisions": revisions, "nextBeforeVersion": cursor})
}

func (s *Server) handleReviseRequirement(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		BaseVersion     int      `json:"baseVersion"`
		Specification   string   `json:"specification"`
		Reason          string   `json:"reason"`
		AffectedTaskIDs []string `json:"affectedTaskIds"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.Specification, input.Reason = strings.TrimSpace(input.Specification), strings.TrimSpace(input.Reason)
	if input.BaseVersion < 1 || input.Specification == "" || len(input.Specification) > projectTextLimit || input.Reason == "" || len(input.Reason) > 2560 || !validAffectedTasks(input.AffectedTaskIDs) {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_REVISION", "supply the base version, specification, reason and an explicit list of affected tasks")
		return
	}
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	revision, err := s.store.ReviseRequirement(r.Context(), uid, r.PathValue("projectID"), input.BaseVersion, store.RequirementRevision{
		RequirementID: r.PathValue("requirementID"), Specification: input.Specification, Reason: input.Reason, AffectedTaskIDs: input.AffectedTaskIDs,
	})
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusCreated, map[string]any{"revision": revision})
}

func (s *Server) handleCreateProjectTask(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		RequirementID string `json:"requirementId"`
		Title         string `json:"title"`
		Goal          string `json:"goal"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.Title, input.Goal = strings.TrimSpace(input.Title), strings.TrimSpace(input.Goal)
	if !projectTitleValid(input.Title) || input.Goal == "" || len(input.Goal) > projectTextLimit {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_TASK", "a title and a task goal are required")
		return
	}
	task, err := s.store.CreateProjectTask(r.Context(), uid, store.ProjectTask{
		ProjectID: r.PathValue("projectID"), RequirementID: strings.TrimSpace(input.RequirementID), Title: input.Title, Goal: input.Goal,
	})
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusCreated, map[string]any{"task": task})
}

func readProjectWorkRequest(w http.ResponseWriter, r *http.Request, input any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(input); err == nil && decoder.Decode(new(json.RawMessage)) == io.EOF {
		return true
	}
	serverutil.WriteError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid project payload")
	return false
}

func projectTitleValid(value string) bool {
	return value != "" && len(value) <= 480
}

func validAffectedTasks(ids []string) bool {
	if ids == nil || len(ids) > 500 {
		return false
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id == "" || len(id) > 128 || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

func projectWorkPage[T, Cursor any](values []T, cursorFor func(T) Cursor) ([]T, Cursor) {
	var cursor Cursor
	if len(values) > store.ProjectPageSize {
		values = values[:store.ProjectPageSize]
		cursor = cursorFor(values[len(values)-1])
	}
	return values, cursor
}

func writeProjectWorkError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		serverutil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "project, requirement, task or machine was not found")
	case errors.Is(err, store.ErrProjectArchived):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_ARCHIVED", err.Error())
	case errors.Is(err, store.ErrConflict):
		serverutil.WriteError(w, http.StatusConflict, "REVISION_CONFLICT", "the requirement has a newer version")
	case errors.Is(err, store.ErrProjectDirectoryNotAdvertised):
		serverutil.WriteError(w, http.StatusBadRequest, "PROJECT_DIRECTORY_UNAVAILABLE", err.Error())
	case errors.Is(err, store.ErrProjectDeliveryUnavailable):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_DELIVERY_UNVERIFIED", err.Error())
	case errors.Is(err, store.ErrProjectDeliveryStale):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_DELIVERY_STALE", err.Error())
	default:
		slog.Error("[hub] project work operation failed", "error", err)
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "project work could not be saved or read")
	}
}
