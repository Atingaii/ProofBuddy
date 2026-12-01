package hub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) handleListProjectSchedules(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListProjectSchedules(r.Context(), uid, r.PathValue("projectID"), r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.ProjectSchedule) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"schedules": items, "nextBeforeId": cursor})
}

func (s *Server) handleCreateProjectSchedule(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		RequestID          string `json:"requestId"`
		TaskID             string `json:"taskId"`
		RequirementVersion *int   `json:"requirementVersion"`
		Prompt             string `json:"prompt"`
		MaxTurns           int    `json:"maxTurns"`
		IntervalSeconds    int64  `json:"intervalSeconds"`
		Enabled            bool   `json:"enabled"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.Prompt = strings.TrimSpace(input.Prompt)
	input.RequestID = strings.TrimSpace(input.RequestID)
	if input.RequestID == "" || len(input.RequestID) > 128 || input.TaskID == "" || input.RequirementVersion == nil || len(input.Prompt) > projectTextLimit || input.MaxTurns < 1 || input.MaxTurns > 12 {
		writeProjectScheduleError(w, store.ErrProjectScheduleInvalid)
		return
	}
	data, err := json.Marshal(input)
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	digest := sha256.Sum256(data)
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	plan, created, err := s.store.CreateProjectSchedule(r.Context(), uid, store.ProjectSchedule{
		ProjectID: r.PathValue("projectID"), TaskID: input.TaskID, RequirementVersion: *input.RequirementVersion,
		Prompt: input.Prompt, MaxTurns: input.MaxTurns, IntervalSeconds: input.IntervalSeconds, Enabled: input.Enabled,
	}, input.RequestID, hex.EncodeToString(digest[:]), time.Now())
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	serverutil.WriteJSON(w, status, map[string]any{"schedule": plan})
}

func (s *Server) handleUpdateProjectSchedule(w http.ResponseWriter, r *http.Request, uid string) {
	var change store.ProjectScheduleUpdate
	if !readProjectWorkRequest(w, r, &change) {
		return
	}
	if change.Prompt != nil {
		prompt := strings.TrimSpace(*change.Prompt)
		change.Prompt = &prompt
	}
	if change.ExpectedRevision < 1 || change.Prompt != nil && len(*change.Prompt) > projectTextLimit || change.MaxTurns != nil && (*change.MaxTurns < 1 || *change.MaxTurns > 12) {
		writeProjectScheduleError(w, store.ErrProjectScheduleInvalid)
		return
	}
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	plan, err := s.store.UpdateProjectSchedule(r.Context(), uid, r.PathValue("projectID"), r.PathValue("scheduleID"), change, time.Now())
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"schedule": plan})
}

func (s *Server) handleListProjectScheduleOccurrences(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListProjectScheduleOccurrences(r.Context(), uid, r.PathValue("projectID"), r.PathValue("scheduleID"), r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.ProjectScheduleOccurrence) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"occurrences": items, "nextBeforeId": cursor})
}

func (s *Server) handleRunProjectSchedule(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		RequestID        string `json:"requestId"`
		ExpectedRevision int64  `json:"expectedRevision"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.RequestID = strings.TrimSpace(input.RequestID)
	if input.RequestID == "" || len(input.RequestID) > 128 || input.ExpectedRevision < 1 {
		writeProjectScheduleError(w, store.ErrProjectScheduleInvalid)
		return
	}
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	item, created, err := s.store.QueueManualProjectSchedule(r.Context(), uid, r.PathValue("projectID"), r.PathValue("scheduleID"), input.RequestID, input.ExpectedRevision, time.Now())
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusAccepted
	}
	serverutil.WriteJSON(w, status, map[string]any{"occurrence": item})
}

func (s *Server) handleCancelProjectScheduleOccurrence(w http.ResponseWriter, r *http.Request, uid string) {
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	ctx := r.Context()
	projectID, scheduleID, occurrenceID := r.PathValue("projectID"), r.PathValue("scheduleID"), r.PathValue("occurrenceID")
	item, err := s.store.ProjectScheduleOccurrence(ctx, uid, projectID, scheduleID, occurrenceID)
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	if item.State == "canceled" {
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"occurrence": item})
		return
	}
	if item.State != "pending" && item.State != "deferred" {
		writeProjectScheduleError(w, store.ErrProjectScheduleClosed)
		return
	}
	plan, err := s.store.ProjectSchedule(ctx, uid, projectID, scheduleID)
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	input, err := projectScheduleTaskRequest(item)
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	receipt, err := s.projectScheduleReceipt(ctx, uid, projectID, plan.TaskID, input)
	if err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	now := time.Now()
	if receipt != nil {
		item = acceptedProjectScheduleOccurrence(item, *receipt)
		if err := s.store.ResolveProjectScheduleOccurrence(ctx, item, false, now); err != nil {
			writeProjectScheduleError(w, err)
			return
		}
		writeProjectScheduleError(w, store.ErrProjectScheduleClosed)
		return
	}
	item.State, item.NextAttemptAt, item.Reason = "canceled", 0, "CANCELED_BY_OWNER"
	if err := s.store.ResolveProjectScheduleOccurrence(ctx, item, false, now); err != nil {
		writeProjectScheduleError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"occurrence": item})
}

func writeProjectScheduleError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrProjectScheduleInvalid):
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_PROJECT_SCHEDULE", "check the required request id, revision, interval, and run limits")
	case errors.Is(err, store.ErrProjectScheduleRequestConflict):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_SCHEDULE_REQUEST_CONFLICT", err.Error())
	case errors.Is(err, store.ErrProjectScheduleUnbounded):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_SCHEDULE_UNBOUNDED_RUN", err.Error())
	case errors.Is(err, store.ErrProjectScheduleRevision):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_SCHEDULE_REVISION_CHANGED", err.Error())
	case errors.Is(err, store.ErrProjectScheduleDisabled):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_SCHEDULE_PAUSED", err.Error())
	case errors.Is(err, store.ErrProjectDispatchPaused):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_DISPATCH_PAUSED", err.Error())
	case errors.Is(err, store.ErrProjectScheduleClosed):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_SCHEDULE_OCCURRENCE_CLOSED", err.Error())
	default:
		writeProjectExecutionError(w, err)
	}
}

func (s *Server) runProjectSchedules(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			pass, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := s.dispatchProjectSchedules(pass, time.Now())
			cancel()
			if err != nil && ctx.Err() == nil {
				slog.Warn("[hub] project schedule dispatch failed", "error", err)
			}
		}
	}
}

func (s *Server) dispatchProjectSchedules(ctx context.Context, now time.Time) error {
	for range 10 {
		if _, err := s.store.QueueDueProjectSchedule(ctx, now); errors.Is(err, store.ErrNotFound) {
			break
		} else if err != nil {
			return err
		}
	}
	for range 10 {
		err := s.dispatchNextProjectSchedule(ctx, now)
		if errors.Is(err, store.ErrNotFound) {
			break
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) dispatchNextProjectSchedule(ctx context.Context, now time.Time) error {
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	job, err := s.store.NextProjectScheduleDispatch(ctx, now)
	if err != nil {
		return err
	}
	item, pause, err := s.deliverProjectScheduleOccurrence(ctx, job, now)
	if err != nil {
		return err
	}
	return s.store.ResolveProjectScheduleOccurrence(ctx, item, pause, now)
}

func projectScheduleTaskRequest(item store.ProjectScheduleOccurrence) (projectTaskRunRequest, error) {
	input := projectTaskRunRequest{
		RequirementVersion: item.RequirementVersion, Prompt: item.Prompt, MaxTurns: item.MaxTurns, RequestID: item.ID,
	}
	err := input.setRequestDigest()
	return input, err
}

func (s *Server) projectScheduleReceipt(ctx context.Context, uid, projectID, taskID string, input projectTaskRunRequest) (*store.ProjectTaskPromptReceipt, error) {
	receipt, err := s.store.ProjectTaskPromptReceipt(ctx, uid, projectID, taskID, input.RequestID)
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if receipt.Digest != input.requestDigest {
		return nil, &operationError{http.StatusConflict, "PROJECT_TASK_REQUEST_CONFLICT", "the task request belongs to a different instruction"}
	}
	return &receipt, nil
}

func acceptedProjectScheduleOccurrence(item store.ProjectScheduleOccurrence, receipt store.ProjectTaskPromptReceipt) store.ProjectScheduleOccurrence {
	item.State, item.RunID, item.PromptSeq, item.NextAttemptAt, item.Reason = "accepted", receipt.RunID, receipt.PromptSeq, 0, ""
	item.Attempts++
	return item
}

func (s *Server) deliverProjectScheduleOccurrence(ctx context.Context, job store.ProjectScheduleDispatch, now time.Time) (store.ProjectScheduleOccurrence, bool, error) {
	item := job.Occurrence
	input, err := projectScheduleTaskRequest(item)
	if err != nil {
		return item, false, err
	}
	receipt, err := s.projectScheduleReceipt(ctx, job.UserID, job.ProjectID, job.TaskID, input)
	if err != nil {
		var conflict *operationError
		if errors.As(err, &conflict) {
			item.State, item.NextAttemptAt, item.Reason = "blocked", 0, conflict.Code
			return item, true, nil
		}
		return item, false, err
	}
	if receipt != nil {
		return acceptedProjectScheduleOccurrence(item, *receipt), false, nil
	}
	if job.DispatchPaused {
		// The receipt was removed after selecting a recovery-only occurrence.
		return item, false, store.ErrNotFound
	}
	if job.Archived {
		item.State, item.NextAttemptAt, item.Reason = "blocked", 0, "PROJECT_ARCHIVED"
		return item, true, nil
	}
	if !job.Enabled || job.CurrentRevision != item.ScheduleRevision {
		item.State, item.NextAttemptAt, item.Reason = "canceled", 0, "PROJECT_SCHEDULE_REVISION_CHANGED"
		return item, false, nil
	}
	_, _, runErr := s.runProjectTask(ctx, job.UserID, job.ProjectID, job.TaskID, input)
	receipt, err = s.projectScheduleReceipt(ctx, job.UserID, job.ProjectID, job.TaskID, input)
	if err != nil {
		return item, false, err
	}
	if receipt != nil {
		return acceptedProjectScheduleOccurrence(item, *receipt), false, nil
	}
	item, pause := projectScheduleDispatchFailure(item, runErr, s.pool.AgentOnline(job.AgentID), now)
	return item, pause, nil
}

func projectScheduleDispatchFailure(item store.ProjectScheduleOccurrence, err error, online bool, now time.Time) (store.ProjectScheduleOccurrence, bool) {
	var operation *operationError
	reason := "STORE_ERROR"
	transient := true
	switch {
	case err == nil:
		reason = "PROJECT_TASK_RECEIPT_UNCONFIRMED"
	case errors.As(err, &operation):
		reason = operation.Code
		transient = operation.Status >= http.StatusInternalServerError || reason == "AGENT_OFFLINE"
		if reason == "PROJECT_TASK_RUNTIME_UNAVAILABLE" && !online {
			reason, transient = "AGENT_OFFLINE", true
		}
	case errors.Is(err, store.ErrProjectArchived):
		reason, transient = "PROJECT_ARCHIVED", false
	case errors.Is(err, store.ErrProjectDirectoryNotAdvertised):
		reason, transient = "PROJECT_DIRECTORY_UNAVAILABLE", false
	case errors.Is(err, store.ErrNotFound):
		reason, transient = "NOT_FOUND", false
	}
	if reason == "RUN_ACTIVE" || errors.Is(err, store.ErrOrchestrationRunActive) {
		item.State, item.NextAttemptAt, item.Reason = "deferred", now.Add(time.Minute).Unix(), "RUN_ACTIVE"
		return item, false
	}
	item.Attempts++
	item.Reason = reason
	if transient && item.Attempts < 5 {
		item.State = "deferred"
		item.NextAttemptAt = now.Add((15 * time.Second) << (item.Attempts - 1)).Unix()
		return item, false
	}
	item.State, item.NextAttemptAt = "blocked", 0
	return item, true
}
