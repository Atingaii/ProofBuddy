package hub

import (
	"errors"
	"net/http"

	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) handleGetProjectDispatchPolicy(w http.ResponseWriter, r *http.Request, uid string) {
	policy, err := s.store.ProjectDispatchPolicy(r.Context(), uid)
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"policy": policy})
}

func (s *Server) handleSetProjectDispatchPolicy(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		Paused           *bool `json:"paused"`
		ExpectedRevision int64 `json:"expectedRevision"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	if input.Paused == nil || input.ExpectedRevision < 1 {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_PROJECT_DISPATCH_POLICY", "supply paused and the current revision")
		return
	}
	// Order policy updates with acceptance of scheduled task instructions.
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	policy, err := s.store.SetProjectDispatchPolicy(r.Context(), uid, input.ExpectedRevision, *input.Paused)
	if errors.Is(err, store.ErrConflict) {
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_DISPATCH_POLICY_CHANGED", "reload the dispatch policy before changing it")
		return
	}
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"policy": policy})
}
