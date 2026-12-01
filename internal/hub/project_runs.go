package hub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

type projectTaskRunRequest struct {
	RequirementVersion int      `json:"requirementVersion"`
	Prompt             string   `json:"prompt"`
	Template           string   `json:"template"`
	MaxTurns           int      `json:"maxTurns"`
	RestartNativeTasks []string `json:"restartNativeTasks,omitempty"`
	RequestID          string   `json:"requestId,omitempty"`
	AssistantRouteID   string   `json:"-"`
	requestDigest      string
}

func (input *projectTaskRunRequest) setRequestDigest() error {
	data, err := json.Marshal(input)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(data)
	input.requestDigest = hex.EncodeToString(digest[:])
	return nil
}

func (s *Server) handleGetProjectTask(w http.ResponseWriter, r *http.Request, uid string) {
	detail, err := s.store.ProjectTaskDetail(r.Context(), uid, r.PathValue("projectID"), r.PathValue("taskID"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	scope := detail.Execution
	result := map[string]any{"id": scope.TaskID, "projectId": scope.ProjectID, "title": scope.TaskTitle, "goal": scope.Goal,
		"requirementId": scope.RequirementID, "requirementVersion": scope.RequirementVersion, "archived": scope.Archived,
		"runId": scope.RunID, "runRequirementVersion": scope.RunRequirementVersion, "lastPromptSeq": scope.LastPromptSeq,
		"deliveryCandidate": detail.DeliveryCandidate}
	if detail.RunStatus != "" {
		result["runStatus"] = detail.RunStatus
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"task": result})
}

func (s *Server) handleRunProjectTask(w http.ResponseWriter, r *http.Request, uid string) {
	var input projectTaskRunRequest
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	if input.RequestID != "" {
		input.RequestID = strings.TrimSpace(input.RequestID)
		if len(input.RequestID) == 0 || len(input.RequestID) > 128 {
			serverutil.WriteError(w, http.StatusBadRequest, "BAD_PROJECT_TASK_REQUEST_ID", "request id must contain 1 to 128 bytes")
			return
		}
		if err := input.setRequestDigest(); err != nil {
			writeProjectExecutionError(w, err)
			return
		}
	}
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	ctx := r.Context()
	projectID, taskID := r.PathValue("projectID"), r.PathValue("taskID")
	if input.RequestID != "" && s.replayProjectTaskRun(w, ctx, uid, projectID, taskID, input) {
		return
	}
	run, created, err := s.runProjectTask(ctx, uid, projectID, taskID, input)
	if err != nil {
		writeProjectExecutionError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	result := map[string]any{"run": run}
	if input.RequestID != "" {
		receipt, err := s.store.ProjectTaskPromptReceipt(ctx, uid, projectID, taskID, input.RequestID)
		if err != nil {
			writeProjectExecutionError(w, err)
			return
		}
		result["receipt"] = receipt
	}
	serverutil.WriteJSON(w, status, result)
}

func (s *Server) replayProjectTaskRun(w http.ResponseWriter, ctx context.Context, uid, projectID, taskID string, input projectTaskRunRequest) bool {
	receipt, err := s.store.ProjectTaskPromptReceipt(ctx, uid, projectID, taskID, input.RequestID)
	if errors.Is(err, store.ErrNotFound) {
		return false
	}
	if err != nil {
		writeProjectExecutionError(w, err)
		return true
	}
	if receipt.Digest != input.requestDigest {
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_TASK_REQUEST_CONFLICT", "this request id already belongs to a different task instruction")
		return true
	}
	run, err := s.store.OrchestrationRunByID(ctx, receipt.RunID, uid)
	if err != nil {
		writeProjectExecutionError(w, err)
		return true
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"run": run, "receipt": receipt})
	return true
}

// The caller serializes project prompt acceptance with requirement revisions.
func (s *Server) runProjectTask(ctx context.Context, uid, projectID, taskID string, input projectTaskRunRequest) (store.OrchestrationRun, bool, error) {
	scope, err := s.store.ProjectTaskExecution(ctx, uid, projectID, taskID)
	if err != nil {
		return store.OrchestrationRun{}, false, err
	}
	if scope.Archived {
		return store.OrchestrationRun{}, false, store.ErrProjectArchived
	}
	if input.RequirementVersion != scope.RequirementVersion {
		return store.OrchestrationRun{}, false, &operationError{http.StatusConflict, "PROJECT_TASK_REVISION_CHANGED", "read the task and explicitly use its current requirement version"}
	}
	if err := s.validateProjectExecutionDirectory(ctx, uid, scope); err != nil {
		return store.OrchestrationRun{}, false, err
	}
	caps, _ := s.pool.AgentCapabilities(scope.AgentID)
	if !projectTaskRuntimeAvailable(caps, protocol.ProjectTaskContextVersion) {
		return store.OrchestrationRun{}, false, &operationError{http.StatusConflict, "PROJECT_TASK_RUNTIME_UNAVAILABLE", "connect a Bridge that supports durable project tasks"}
	}
	scope.AssistantRouteID = input.AssistantRouteID
	scope.RequestID = input.RequestID
	scope.RequestDigest = input.requestDigest
	prompt := strings.TrimSpace(input.Prompt)
	if prompt == "" {
		prompt = scope.Goal
	}
	req := orchestrationCreateRequest{AgentID: scope.AgentID, CWD: scope.CWD, Title: scope.TaskTitle, Template: input.Template,
		ExecutionMode: "bounded", Prompt: prompt, MaxTurns: input.MaxTurns, ProjectTask: &scope, RestartNativeTasks: input.RestartNativeTasks}
	if scope.RunID == "" {
		run, err := s.createOrchestrationOperation(ctx, uid, req, "")
		return run, err == nil, err
	}
	run, err := s.store.OrchestrationRunByID(ctx, scope.RunID, uid)
	if errors.Is(err, store.ErrNotFound) {
		return store.OrchestrationRun{}, false, &operationError{http.StatusConflict, "PROJECT_TASK_HISTORY_MISSING", "the task's saved run is unavailable"}
	}
	if err != nil {
		return store.OrchestrationRun{}, false, err
	}
	if scope.LastPromptSeq == 0 && run.Status == store.OrchestrationQueued && len(input.RestartNativeTasks) == 0 && (input.Template == "" || input.Template == run.Template) {
		// Older versions could reserve a project run without accepting an
		// instruction. Continue the same empty reservation with the current input.
		if run.Template != "" && !collaborationTemplateAvailable(caps, run.Template) {
			return store.OrchestrationRun{}, false, &operationError{http.StatusConflict, "ORCHESTRATION_CAPABILITY_UNAVAILABLE", errCollaborationTemplateUnavailable.Error()}
		}
		user, err := s.store.UserByID(ctx, uid)
		if err != nil {
			return store.OrchestrationRun{}, false, err
		}
		response := &operationValidation{}
		maxTurns := run.MaxTurns
		if input.MaxTurns > 0 {
			maxTurns = input.MaxTurns
		}
		start, ok := s.normalizeOrchestrationStart(response, orchestrationStartRequest{ProjectTask: &scope,
			ExecutionMode: run.ExecutionMode, Template: run.Template, AgentID: run.AgentID, CWD: run.CWD, Prompt: prompt,
			Mode: run.Mode, WorkerPair: run.WorkerPair, FirstCLI: run.FirstCLI, Profile: run.Profile, VerificationMode: run.VerificationMode,
			MaxTurns: maxTurns, NativeContextCompaction: run.NativeContextCompaction,
			PlanWorkspace: s.featureEnabled(rollout.FeatureOrchestrationPlanWorkspace, user)})
		if !ok {
			return store.OrchestrationRun{}, false, response.failure()
		}
		scope.ReservedRunMaxTurns = start.MaxTurns
		run.MaxTurns = start.MaxTurns
		if err := s.startOrchestration(ctx, run, start, nil, false, true); err != nil {
			return store.OrchestrationRun{}, false, err
		}
		run.Status = store.OrchestrationRunning
		run.Prompt = start.Prompt
		return run, false, nil
	}
	run, err = s.continueOrchestrationOperation(ctx, uid, run, req, "")
	return run, false, err
}

func writeProjectExecutionError(w http.ResponseWriter, err error) {
	var operation *operationError
	if errors.As(err, &operation) {
		writeOperationError(w, err)
	} else {
		writeProjectWorkError(w, err)
	}
}

func (s *Server) validateProjectExecutionDirectory(ctx context.Context, uid string, scope store.ProjectTaskExecution) error {
	agent, err := s.visibleAgentByID(ctx, uid, scope.AgentID)
	if err != nil {
		return err
	}
	if !slices.Contains(agent.WorkingDirs, scope.CWD) {
		return store.ErrProjectDirectoryNotAdvertised
	}
	return nil
}

func (s *Server) projectTaskForContinuation(ctx context.Context, uid string, run store.OrchestrationRun, req orchestrationCreateRequest) (*store.ProjectTaskExecution, error) {
	scope, err := s.store.ProjectTaskExecutionByRun(ctx, uid, run.ID)
	if errors.Is(err, store.ErrNotFound) && req.ProjectTask == nil {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if scope.Archived {
		return nil, &operationError{http.StatusConflict, "PROJECT_ARCHIVED", store.ErrProjectArchived.Error()}
	}
	if requested := req.ProjectTask; requested != nil {
		if requested.TaskID != scope.TaskID || requested.RequirementVersion != scope.RequirementVersion {
			return nil, &operationError{http.StatusConflict, "PROJECT_TASK_REVISION_CHANGED", "the project task changed before the follow-up was accepted"}
		}
		scope.AssistantRouteID = requested.AssistantRouteID
		scope.RequestID = requested.RequestID
		scope.RequestDigest = requested.RequestDigest
	} else if scope.RunRequirementVersion != scope.RequirementVersion {
		return nil, &operationError{http.StatusConflict, "PROJECT_TASK_REVISION_CHANGED", "continue from the project task to adopt the current requirement version"}
	}
	if (req.CWD != "" && req.CWD != scope.CWD) || scope.AgentID != run.AgentID || scope.CWD != run.CWD {
		return nil, &operationError{http.StatusConflict, "WORKSPACE_CONFLICT", "project task continuation requires the original machine and directory"}
	}
	if (req.WorkerPair != "" && req.WorkerPair != run.WorkerPair) || (req.Mode != "" && req.Mode != run.Mode) ||
		(req.FirstCLI != "" && req.FirstCLI != run.FirstCLI) || (req.Profile != "" && req.Profile != run.Profile) ||
		len(req.WorkerProfilePresetIDs) > 0 || len(req.WorkerProfileEfforts) > 0 || len(req.WorkerProfileModels) > 0 {
		return nil, &operationError{http.StatusConflict, "PROJECT_PARTICIPANT_CONFLICT", "the project task keeps its original collaboration roles and runtime configuration"}
	}
	if err := s.validateProjectExecutionDirectory(ctx, uid, scope); err != nil {
		return nil, &operationError{http.StatusConflict, "PROJECT_DIRECTORY_UNAVAILABLE", "the original project directory is no longer reported by its machine"}
	}
	if caps, _ := s.pool.AgentCapabilities(scope.AgentID); !projectTaskRuntimeAvailable(caps, protocol.ProjectTaskContextVersion) {
		return nil, &operationError{http.StatusConflict, "PROJECT_TASK_RUNTIME_UNAVAILABLE", "connect a Bridge that supports durable project tasks"}
	}
	return &scope, nil
}

func (s *Server) handleListProjectDeliveries(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListProjectDeliveries(r.Context(), uid, r.PathValue("projectID"), r.PathValue("taskID"), r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.ProjectDelivery) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"deliveries": items, "nextBeforeId": cursor})
}

func (s *Server) handleSubmitProjectDelivery(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		Head               string `json:"head"`
		RequirementVersion int    `json:"requirementVersion"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	input.Head = strings.ToLower(strings.TrimSpace(input.Head))
	if !store.ValidProjectDeliveryHead(input.Head) || input.RequirementVersion < 0 {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_DELIVERY", "a full Git commit and the task's requirement version are required")
		return
	}
	delivery, err := s.store.SubmitProjectDelivery(r.Context(), uid, r.PathValue("projectID"), r.PathValue("taskID"), input.Head, input.RequirementVersion)
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"delivery": delivery})
}

func (s *Server) handleAcceptProjectDelivery(w http.ResponseWriter, r *http.Request, uid string) {
	delivery, err := s.store.AcceptProjectDelivery(r.Context(), uid, r.PathValue("projectID"), r.PathValue("taskID"), r.PathValue("deliveryID"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"delivery": delivery})
}
