package store

import "context"

type InboxRun struct {
	ID      string `json:"id"`
	AgentID string `json:"agentId"`
	Title   string `json:"title"`
}

const InboxRunLimit = 24

func (s *Store) ActiveInboxRuns(ctx context.Context, uid string) ([]InboxRun, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, agent_id, title FROM orchestration_runs
		WHERE user_id = ? AND status IN ('queued','running') AND delete_requested = 0
		ORDER BY updated_at DESC, id DESC LIMIT ?`, uid, InboxRunLimit+1)
	return readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (InboxRun, error) {
		var item InboxRun
		err := row.Scan(&item.ID, &item.AgentID, &item.Title)
		return item, err
	})
}

type InboxDelivery struct {
	ProjectID          string `json:"projectId"`
	TaskID             string `json:"taskId"`
	DeliveryID         string `json:"deliveryId"`
	RunID              string `json:"runId"`
	Title              string `json:"title"`
	RequirementVersion int    `json:"requirementVersion"`
	GitHead            string `json:"gitHead"`
}

func (s *Store) PendingInboxDeliveries(ctx context.Context, uid string) ([]InboxDelivery, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id, t.id, d.id, d.run_id, t.title, d.requirement_version, d.git_head
		FROM project_task_deliveries d JOIN project_tasks t ON t.id = d.task_id JOIN projects p ON p.id = t.project_id
		JOIN project_task_runs b ON b.task_id = t.id AND b.run_id = d.run_id AND b.last_prompt_seq = d.prompt_seq
		WHERE p.user_id = ? AND p.archived_at = 0 AND d.accepted_at = 0 AND t.status = 'needs_review'
		AND COALESCE(t.requirement_version,0) = d.requirement_version AND b.requirement_version = d.requirement_version
		ORDER BY d.created_at DESC, d.id DESC LIMIT ?`, uid, ProjectPageSize+1)
	return readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (InboxDelivery, error) {
		var item InboxDelivery
		err := row.Scan(&item.ProjectID, &item.TaskID, &item.DeliveryID, &item.RunID, &item.Title, &item.RequirementVersion, &item.GitHead)
		return item, err
	})
}

type InboxScheduleIssue struct {
	ProjectID          string `json:"projectId"`
	ProjectName        string `json:"projectName"`
	TaskID             string `json:"taskId"`
	TaskTitle          string `json:"taskTitle"`
	ScheduleID         string `json:"scheduleId"`
	OccurrenceID       string `json:"occurrenceId"`
	RequirementVersion int    `json:"requirementVersion"`
	State              string `json:"state"`
	Reason             string `json:"reason"`
	NextAttemptAt      int64  `json:"nextAttemptAt,omitempty"`
}

func (s *Store) PendingInboxScheduleIssues(ctx context.Context, uid string) ([]InboxScheduleIssue, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id, p.name, t.id, t.title, plan.id, o.id,
		o.requirement_version, o.state, o.reason, o.next_attempt_at
		FROM projects p JOIN project_schedules plan ON plan.project_id = p.id
		JOIN project_tasks t ON t.id = plan.task_id
		LEFT JOIN project_dispatch_policies policy ON policy.user_id = p.user_id
		JOIN project_schedule_occurrences o ON o.schedule_id = plan.id AND o.id = CASE
			WHEN plan.enabled = 0 THEN plan.auto_paused_occurrence_id
			WHEN COALESCE(policy.paused, 0) = 0 THEN (
				SELECT issue.id FROM project_schedule_occurrences issue
				WHERE issue.schedule_id = plan.id AND issue.schedule_revision = plan.revision
				AND issue.state = 'deferred' AND issue.reason = 'AGENT_OFFLINE'
				ORDER BY issue.rowid DESC LIMIT 1)
		END
		WHERE p.user_id = ? AND p.archived_at = 0
		AND (plan.enabled = 1 OR (o.state = 'blocked' AND o.schedule_revision = plan.revision - 1))
		ORDER BY (o.state = 'blocked') DESC, o.created_at DESC, o.id DESC LIMIT ?`, uid, ProjectPageSize+1)
	return readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (InboxScheduleIssue, error) {
		var item InboxScheduleIssue
		err := row.Scan(&item.ProjectID, &item.ProjectName, &item.TaskID, &item.TaskTitle, &item.ScheduleID,
			&item.OccurrenceID, &item.RequirementVersion, &item.State, &item.Reason, &item.NextAttemptAt)
		return item, err
	})
}
