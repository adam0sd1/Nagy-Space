export type AccountStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type PaymentPlanType = 'bundle' | 'per_session';

export interface GroupScheduleSlot {
  id: string;
  day: string;
  time: string;
  duration_minutes: number;
}

export interface ProfileRow {
  id: string;
  full_name: string;
  email: string;
  role: 'admin' | 'teacher' | 'student';
  avatar_url: string | null;
  account_status: AccountStatus;
  whatsapp_phone: string | null;
  auto_approve_students: boolean;
  rejection_reason: string | null;
  pending_review_kind?: 'private_student' | 'teacher' | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at?: string;
}

export interface RegistrationGroupOption {
  id: string;
  name: string;
  subject?: string | null;
  description?: string | null;
  max_students?: number | null;
  current_students_count?: number;
  schedule_days?: string[];
  schedule_time?: string | null;
  session_duration_minutes?: number;
  schedule_slots?: GroupScheduleSlot[];
  schedule_recurring_weekly?: boolean;
  price?: number;
  per_session_price?: number;
  bundle_sessions_count?: number;
  bundle_duration_months?: number | null;
  allow_bundle_payment?: boolean;
  allow_per_session_payment?: boolean;
  requires_coupon?: boolean;
  is_open_for_join?: boolean;
  auto_approve?: boolean;
  is_full?: boolean;
  teacher_notes?: string | null;
}

export interface RegistrationTeacherOption {
  teacher_id: string;
  full_name: string;
  whatsapp_phone: string | null;
  auto_approve_students: boolean;
  groups: RegistrationGroupOption[];
}

export interface StudentJoinRequestRow {
  id: string;
  student_id: string;
  teacher_id: string;
  group_id: string;
  status: 'pending' | 'approved' | 'rejected';
  student_note: string | null;
  payment_plan?: PaymentPlanType;
  reviewed_at: string | null;
  created_at: string;
  student?: ProfileRow | null;
  group?: Pick<GroupRow, 'id' | 'name'> | null;
}

export interface PendingRequestDetails {
  request_id: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  reviewed_at: string | null;
  student_note: string | null;
  teacher_id: string;
  teacher_name: string;
  teacher_whatsapp: string | null;
  auto_approve_students: boolean;
  group_id: string;
  group_name: string;
}

export interface GroupRow {
  id: string;
  teacher_id: string;
  name: string;
  description: string;
  invite_code: string;
  subject?: string | null;
  max_students?: number | null;
  schedule_days?: string[];
  schedule_time?: string | null;
  session_duration_minutes?: number;
  schedule_slots?: GroupScheduleSlot[];
  schedule_recurring_weekly?: boolean;
  price?: number;
  per_session_price?: number;
  bundle_sessions_count?: number;
  bundle_duration_months?: number | null;
  allow_bundle_payment?: boolean;
  allow_per_session_payment?: boolean;
  requires_coupon?: boolean;
  is_open_for_join?: boolean;
  auto_approve_override?: boolean | null;
  teacher_notes?: string | null;
  created_at: string;
  updated_at: string;
}

export interface GroupMemberRow {
  id: string;
  group_id: string;
  student_id: string;
  payment_plan?: PaymentPlanType;
  joined_at: string;
  profiles?: ProfileRow | null;
}

export interface SessionRow {
  id: string;
  teacher_id: string;
  group_id: string | null;
  title: string;
  room_code: string;
  status: 'scheduled' | 'live' | 'ended';
  scheduled_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_minutes?: number;
  is_recurring_weekly?: boolean;
  price?: number;
  requires_coupon?: boolean;
  media_provider: 'p2p' | 'daily';
  daily_room_url: string | null;
  waiting_room_enabled: boolean;
  students_can_draw: boolean;
  allowed_tools: string[];
  chat_enabled: boolean;
  follow_teacher: boolean;
  points_enabled?: boolean;
  points_correct?: number;
  points_participation?: number;
  created_at: string;
  updated_at: string;
}

export interface SessionParticipantRow {
  id: string;
  session_id: string;
  user_id: string;
  status: 'waiting' | 'admitted' | 'rejected' | 'kicked';
  can_draw_override: boolean | null;
  allowed_tools_override: string[] | null;
  mic_allowed: boolean;
  cam_allowed: boolean;
  screen_allowed: boolean;
  /** Waiting-room request time (NOT actual entry). */
  joined_at: string;
  /** Actual entry/approval time; null while waiting. Legacy rows may lack it. */
  admitted_at?: string | null;
  left_at: string | null;
  total_seconds: number;
  credit_consumed?: boolean;
  updated_at: string;
}

export interface BoardSnapshotRow {
  id: string;
  session_id: string;
  teacher_id: string;
  file_path: string;
  summary_json: Record<string, any>;
  created_at: string;
}

export interface PollRow {
  id: string;
  session_id: string;
  teacher_id: string;
  question: string;
  options: any[];
  allow_multiple: boolean;
  is_active: boolean;
  created_at: string;
  closed_at: string | null;
}

export interface PollResponseRow {
  id: string;
  poll_id: string;
  session_id: string;
  student_id: string;
  selected_options: any[];
  created_at: string;
}

export interface ChatMessageRow {
  id: string;
  session_id: string;
  sender_id: string;
  content: string;
  created_at: string;
}

export interface EngagementLogRow {
  id: string;
  session_id: string;
  student_id: string;
  event_type: 'hand_raise' | 'mic_active' | 'draw_action' | 'poll_answer' | 'chat_msg';
  meta: Record<string, any>;
  created_at: string;
}

export interface CouponRow {
  id: string;
  code: string;
  title: string;
  created_by: string;
  teacher_id: string | null;
  scope_type: 'all' | 'group' | 'session';
  group_id: string | null;
  session_id: string | null;
  target_student_id: string | null;
  discount_type: 'full' | 'percent' | 'fixed';
  discount_value: number;
  max_uses: number;
  used_count: number;
  granted_sessions_count?: number | null;
  is_platform_wide?: boolean;
  is_active: boolean;
  expires_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface CouponRedemptionRow {
  id: string;
  coupon_id: string;
  student_id: string;
  target_type: 'group' | 'session';
  target_id: string;
  plan_type?: 'bundle' | 'per_session' | 'session';
  original_price: number;
  discount_applied: number;
  final_price: number;
  status?: 'completed' | 'pending_partial' | 'partial_applied' | 'revoked';
  amount_covered?: number;
  amount_remaining?: number;
  granted_sessions_count?: number | null;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
  revoked_by?: string | null;
  revoked_at?: string | null;
  redeemed_at: string;
}

export interface StudentAccessGrantRow {
  id: string;
  student_id: string;
  target_type: 'group' | 'session';
  target_id: string;
  plan_type?: 'bundle' | 'per_session' | 'session';
  total_sessions?: number | null;
  remaining_sessions?: number | null;
  coupon_id: string | null;
  granted_by: string | null;
  granted_at: string;
}

export interface AttendanceReportRow {
  id: string;
  sessionId: string;
  sessionTitle: string;
  sessionStatus: SessionRow['status'];
  sessionDate?: string;
  groupId?: string | null;
  groupName: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  participantStatus: SessionParticipantRow['status'];
  /** Waiting-room request time. */
  joinedAt: string;
  /** Actual entry/approval time; null if never admitted. */
  admittedAt?: string | null;
  leftAt: string | null;
  durationMinutes: number;
  handRaises: number;
  messagesCount: number;
  micCount: number;
  drawCount: number;
  pollAnswersCount: number;
  totalPollsInSession: number;
  pollCorrectCount?: number;
  pollGradedCount?: number;
  pollSummaryText: string;
}

export interface ReportSummary {
  totalSessions: number;
  totalRecords: number;
  avgDurationMinutes: number;
  totalInteractions: number;
  totalPollAnswers: number;
  attendanceRatePct?: number;
  waitingCount?: number;
  notEnteredCount?: number;
  activeStudentsCount?: number;
  quizAccuracyPct?: number | null;
}
