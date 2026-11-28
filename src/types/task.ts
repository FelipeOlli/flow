export type Pillar = "trabalho" | "saude" | "familia" | "espiritualidade";

/** Responsável pela execução do evento (quem você delegou). */
export interface TaskDelegate {
  /** Nome da pessoa — é o identificador principal. */
  name?: string;
  /** E-mail, quando conhecido (convidado do evento). */
  email?: string;
}

export interface FlowTask {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  isComplete: boolean;
  isImportant?: boolean;
  isDelegable?: boolean;
  /** Quem foi responsável por entregar este evento. */
  delegateTo?: TaskDelegate;
  category?: "operational" | "strategic";
  pillar?: Pillar;
  colorId?: string;
  description?: string;
  isAllDay: boolean;
  calendarId?: string;
  calendarName?: string;
  calendarBgColor?: string;
  attendees?: TaskAttendee[];
  selfResponseStatus?: AttendanceStatus;
  /** Link da videoconferência (Google Meet, conferenceData). */
  meetingUrl?: string;
  /** Local físico do evento, vem do campo `location` do Google Calendar. */
  location?: string;
  isCancelled?: boolean;
  /** True se o evento tem RRULE ou é instância de série (singleEvents expandido). */
  isRecurring?: boolean;
  /** Ex.: "Semanalmente (seg, qua)" */
  recurrenceSummary?: string;
  /** Ex.: "Termina em …" ou "Termina após N ocorrências" */
  recurrenceEndHint?: string;
  /** Código curto da periodicidade: "D", "S", "M", "A", "2S" (quinzenal), etc. */
  recurrenceCode?: string;
  /** ISO 8601 — quando o evento foi criado no Google Calendar */
  createdAt?: string;
  /** ISO 8601 — última modificação do evento no Google Calendar */
  updatedAt?: string;
  /** ISO 8601 — quando o evento foi marcado como concluído (via flowCompletedAt extended property) */
  completedAt?: string;
  /** DateKey YYYY-MM-DD — dia em que o evento foi migrado pela primeira vez (flowOpenSince). Usado para calcular dias em aberto sem resetar a cada migração. */
  openSince?: string;
  /** Minutos antes do início para o aviso do notificador do Flow. undefined = default (5min), null = sem lembrete. */
  reminderMinutes?: number | null;
}

export type AttendanceStatus = "needsAction" | "declined" | "tentative" | "accepted";

export interface TaskAttendee {
  name?: string;
  email?: string;
  responseStatus?: AttendanceStatus;
}

export interface TimeSlot {
  start: Date;
  end: Date;
}

export interface CreateTaskInput {
  title: string;
  startTime: string;
  endTime: string;
  description?: string;
  /** Local físico do evento. */
  location?: string;
  calendarId?: string;
  /** RRULE array, ex.: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] */
  recurrence?: string[];
  isImportant?: boolean;
  isDelegable?: boolean;
  /** Responsável pela entrega. */
  delegateTo?: TaskDelegate;
  category?: "operational" | "strategic";
  pillar?: Pillar;
  /** Lista de e-mails dos convidados */
  attendees?: string[];
  /** Minutos antes do início para o aviso do notificador do Flow. null = sem lembrete. */
  reminderMinutes?: number | null;
}

export interface UpdateTaskInput {
  title?: string;
  startTime?: string;
  endTime?: string;
  description?: string;
  /** Local físico do evento. String vazia remove. */
  location?: string;
  isComplete?: boolean;
  isImportant?: boolean;
  isDelegable?: boolean;
  /** Responsável pela entrega. null = remover a delegação. */
  delegateTo?: TaskDelegate | null;
  category?: "operational" | "strategic" | null;
  pillar?: Pillar | null;
  calendarId?: string;
  targetCalendarId?: string;
  attendanceStatus?: Exclude<AttendanceStatus, "needsAction">;
  attendees?: string[];
  recurrence?: string[];
  /** Encerra a repetição da série: a ocorrência editada vira a última (UNTIL inclusivo) */
  removeRecurrence?: boolean;
  completeScope?: "this" | "thisAndFollowing" | "all";
  scope?: "this" | "thisAndFollowing" | "all";
  /** Minutos antes do início para o aviso do notificador do Flow. null = sem lembrete. */
  reminderMinutes?: number | null;
}

export interface CalendarOption {
  id: string;
  name: string;
  bgColor?: string;
}
