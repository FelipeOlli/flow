"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { format, startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, isToday, addDays } from "date-fns";
import { ptBR } from "date-fns/locale";
import { signOut, signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { FlowTask, CreateTaskInput, UpdateTaskInput, Pillar } from "@/types/task";
import { CALENDAR_PILLAR_OVERRIDES } from "@/lib/pillar-config";
import { WEEK_STARTS_ON } from "@/lib/timezone";
import { getConflictIds, packDayEvents, suggestFreeSlots } from "@/components/calendar/calendarLayout";
import { DayView } from "./DayView";
import { ThreeDayView } from "./ThreeDayView";
import { WeekView } from "./WeekView";
import { MonthView } from "./MonthView";
import { StaleGuestEventsPanel } from "./StaleGuestEventsPanel";
import { EventPopover, EventAnchorPoint } from "./EventPopover";
import { TaskForm } from "@/components/tasks/TaskForm";
import { DashboardView } from "@/components/dashboard/DashboardView";
import { WeeklyReviewView } from "@/components/dashboard/WeeklyReviewView";
import { CobrancaView } from "@/components/dashboard/CobrancaView";
import { AcessoView } from "@/components/dashboard/AcessoView";
import { countOverdue } from "@/lib/delegation";
import { getPushStatus, registerPush, unregisterPush, getActiveSubscription, type PushStatus } from "@/lib/push-client";
import { VoiceCaptureModal } from "./VoiceCaptureModal";
import { FileCaptureModal } from "./FileCaptureModal";
import { type ParsedEvent } from "@/lib/openai-event-parser";

type View = "day" | "3days" | "week" | "month";
const LAYERS = {
  fab: "z-[1200]",
  fabBehindOverlay: "z-10",
  toast: "z-[1300]",
} as const;

type MigrationDiagnosticsPayload = {
  sourceEvents?: number;
  pendingEvents?: number;
  completedEvents?: number;
  allDayEvents?: number;
  eligibleTimed?: number;
  eligibleAllDay?: number;
  includeCompletedTimed?: boolean;
  includeAllDayFilter?: boolean;
};

function extractFailedDetailSamples(details: unknown): string[] {
  if (!Array.isArray(details)) return [];
  return details
    .filter((x): x is string => typeof x === "string" && x.includes("✗"))
    .map((s) => s.replace(/^✗\s*/, "").trim())
    .filter(Boolean);
}

function buildManualMigrationMessage(
  migrated: number,
  skipped: number,
  sourceDateKey: string,
  targetDateKey: string,
  diagnostics: MigrationDiagnosticsPayload | undefined,
  details: unknown
): { text: string; autoClearMs: number } {
  const failSamples = extractFailedDetailSamples(details);
  const eligible = (diagnostics?.eligibleTimed ?? 0) + (diagnostics?.eligibleAllDay ?? 0);

  if (migrated > 0) {
    let text = `${migrated} tarefa(s) migrada(s) de ${sourceDateKey} para ${targetDateKey}.`;
    if (skipped > 0) {
      text += `\n${skipped} tarefa(s) falharam.`;
      if (failSamples.length) {
        text += "\nExemplos:";
        for (const s of failSamples.slice(0, 3)) text += `\n— ${s}`;
      }
    }
    if (diagnostics && typeof diagnostics.sourceEvents === "number") {
      text += `\n\nResumo: ${diagnostics.sourceEvents} na origem, ${eligible} elegíveis, ${migrated} migradas, ${skipped} falharam.`;
    }
    return { text, autoClearMs: 8_000 };
  }
  if (skipped > 0) {
    let text = `Nenhuma tarefa foi migrada com sucesso de ${sourceDateKey} para ${targetDateKey}.\n${skipped} tarefa(s) falharam.`;
    if (failSamples.length) {
      text += "\nExemplos:";
      for (const s of failSamples.slice(0, 3)) text += `\n— ${s}`;
    } else {
      text += "\nConfira os logs do servidor para detalhes.";
    }
    if (diagnostics && typeof diagnostics.sourceEvents === "number") {
      text += `\n\nResumo: ${diagnostics.sourceEvents} na origem, ${eligible} elegíveis.`;
    }
    return { text, autoClearMs: 10_000 };
  }
  let text = `Nenhuma tarefa elegível em ${sourceDateKey}.`;
  if (diagnostics && typeof diagnostics.sourceEvents === "number") {
    text += `\n\nNa origem (${sourceDateKey}):\n— Total de eventos (editáveis): ${diagnostics.sourceEvents}`;
    text += `\n— Com horário, pendentes: ${diagnostics.pendingEvents ?? 0}`;
    text += `\n— Concluídos (verde): ${diagnostics.completedEvents ?? 0}`;
    text += `\n— Dia inteiro: ${diagnostics.allDayEvents ?? 0}`;
    text += `\n— Elegíveis com horário: ${diagnostics.eligibleTimed ?? 0}`;
    text += `\n— Elegíveis dia inteiro: ${diagnostics.eligibleAllDay ?? 0}`;
  }
  return { text, autoClearMs: 10_000 };
}

interface CalendarViewProps {
  initialDate?: string;
}

export function CalendarView({ initialDate }: CalendarViewProps) {
  const router = useRouter();
  const [view, setView] = useState<View>("day");
  const [mode, setMode] = useState<"calendar" | "dashboard" | "weeklyReview" | "cobranca" | "acesso">("calendar");
  const showDashboard = mode === "dashboard";
  const showWeeklyReview = mode === "weeklyReview";
  const showCobranca = mode === "cobranca";
  const showAcesso = mode === "acesso";
  /** true quando o calendário não está visível (dashboard/revisão/cobrança no lugar). */
  const inAlternateView = mode !== "calendar";

  // Delegações — base do painel de cobrança. Carregadas em background pro badge do header.
  const [delegatedTasks, setDelegatedTasks] = useState<FlowTask[]>([]);
  const [delegatedLoading, setDelegatedLoading] = useState(true);
  const fetchDelegated = useCallback(async () => {
    setDelegatedLoading(true);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const res = await fetch(`/api/tasks/delegated?tz=${encodeURIComponent(tz)}`);
      if (!res.ok) throw new Error();
      const data: FlowTask[] = await res.json();
      setDelegatedTasks(Array.isArray(data) ? data : []);
    } catch {
      // Silencioso: o painel de cobrança é acessório, não pode derrubar o app.
    } finally {
      setDelegatedLoading(false);
    }
  }, []);
  useEffect(() => {
    void fetchDelegated();
  }, [fetchDelegated]);
  // Recarrega as delegações toda vez que o painel de cobrança é aberto.
  useEffect(() => {
    if (mode === "cobranca") void fetchDelegated();
  }, [mode, fetchDelegated]);
  const overdueDelegations = useMemo(
    () => countOverdue(delegatedTasks, Intl.DateTimeFormat().resolvedOptions().timeZone),
    [delegatedTasks]
  );
  const [dayDisplayMode, setDayDisplayMode] = useState<"grid" | "list" | "calendar" | "hyperfocus">("list");
  const [multiDayDisplayMode, setMultiDayDisplayMode] = useState<"grid" | "list">("grid");
  const [currentDate, setCurrentDate] = useState(() =>
    initialDate ? new Date(initialDate) : new Date()
  );
  const [tasks, setTasks] = useState<FlowTask[]>([]);
  const conflictIds = useMemo(() => getConflictIds(tasks), [tasks]);
  const [loading, setLoading] = useState(true);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [conflictPanelOpen, setConflictPanelOpen] = useState(false);
  const dayConflictTasks = useMemo(() => {
    const dateKey = format(currentDate, "yyyy-MM-dd");
    return tasks
      .filter((t) => !t.isAllDay && t.startTime.startsWith(dateKey) && conflictIds.has(t.id))
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }, [tasks, conflictIds, currentDate]);
  // Concluídos do dia corrente — vão pro painel do topo em vez de ficar na timeline.
  // Recalculado a cada minuto (incluindo virada do dia) via tick do reloginho.
  const [todayTick, setTodayTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTodayTick((v) => v + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const viewDateKey = useMemo(() => format(currentDate, "yyyy-MM-dd"), [currentDate]);
  const todayDateKey = useMemo(() => format(new Date(), "yyyy-MM-dd"), [todayTick]);
  const isViewingToday = viewDateKey === todayDateKey;
  const completedTodayTasks = useMemo(
    () =>
      isViewingToday
        ? tasks.filter(
            (t) => t.isComplete && t.startTime.startsWith(todayDateKey)
          )
        : [],
    [tasks, isViewingToday, todayDateKey]
  );
  // IDs a esconder da timeline do dia. Map para O(1).
  const completedTodayIdSet = useMemo(
    () => new Set(completedTodayTasks.map((t) => t.id)),
    [completedTodayTasks]
  );
  const [showForm, setShowForm] = useState(false);
  const [editingTask, setEditingTask] = useState<FlowTask | null>(null);
  const [formDefaults, setFormDefaults] = useState<Partial<ParsedEvent> & { startTime?: string; endTime?: string }>({});
  const [showVoiceCapture, setShowVoiceCapture] = useState(false);
  const [showCapture, setShowCapture] = useState(false);
  const [eventQueue, setEventQueue] = useState<ParsedEvent[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [queueCreated, setQueueCreated] = useState(0);
  const [queueSkipped, setQueueSkipped] = useState(0);
  const [migrating, setMigrating] = useState(false);
  const [migrateResult, setMigrateResult] = useState<string | null>(null);
  const [manualSourceDate, setManualSourceDate] = useState("");
  const [manualTargetDate, setManualTargetDate] = useState("");
  const [migrationIncludeAllDay, setMigrationIncludeAllDay] = useState(true);
  const [selectedTask, setSelectedTask] = useState<FlowTask | null>(null);

  // Eventos com participantes que ficaram em aberto em dias anteriores — a migração não os
  // leva pro dia seguinte, então sem esta faixa ninguém os veria.
  const [staleGuestTasks, setStaleGuestTasks] = useState<FlowTask[]>([]);
  const fetchStaleGuestTasks = useCallback(async () => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const endDate = startOfDay(new Date());
      const startDate = addDays(endDate, -30);
      const res = await fetch(
        `/api/tasks?startDate=${startDate.toISOString()}&endDate=${endDate.toISOString()}&tz=${encodeURIComponent(tz)}`
      );
      if (!res.ok) return;
      const data: FlowTask[] = await res.json();
      if (!Array.isArray(data)) return;
      setStaleGuestTasks(
        data
          .filter(
            (t) =>
              !t.isComplete &&
              !t.isCancelled &&
              !t.isAllDay &&
              t.selfResponseStatus !== "declined" &&
              (t.attendees?.length ?? 0) > 0
          )
          .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
      );
    } catch {
      // Silencioso: a faixa é acessória, não pode derrubar o app.
    }
  }, []);
  const popoverOpen = selectedTask !== null;
  // Recarrega no boot, na virada do dia e depois de fechar o popover (concluir/reagendar/cancelar).
  useEffect(() => {
    if (!popoverOpen) void fetchStaleGuestTasks();
  }, [fetchStaleGuestTasks, todayDateKey, popoverOpen]);
  const [eventAnchor, setEventAnchor] = useState<EventAnchorPoint | null>(null);
  const [googleConnected, setGoogleConnected] = useState<boolean | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<FlowTask[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const [searchDropdownPos, setSearchDropdownPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchDropdownRef = useRef<HTMLDivElement | null>(null);
  const [migrationMenuOpen, setMigrationMenuOpen] = useState(false);
  const [migrationMenuPos, setMigrationMenuPos] = useState<{ top: number; right: number } | null>(null);
  const migrationMenuRef = useRef<HTMLDivElement | null>(null);
  const migrationButtonRef = useRef<HTMLButtonElement | null>(null);
  const migrateResultClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoPillarPatchedRef = useRef<Set<string>>(new Set());
  const [autoMigrationStatus, setAutoMigrationStatus] = useState<{
    state: "idle" | "running" | "success" | "error";
    finishedAt?: string;
    migrated?: number;
    error?: string;
    diagnostics?: { targetDateKey?: string };
  } | null>(null);
  const [pushStatus, setPushStatus] = useState<PushStatus>("default");
  const [pushActive, setPushActive] = useState(false);
  const [pushModalOpen, setPushModalOpen] = useState(false);
  const pushButtonRef = useRef<HTMLButtonElement | null>(null);
  const [pushModalPos, setPushModalPos] = useState<{ top: number; right: number } | null>(null);
  const [autoFitOpen, setAutoFitOpen] = useState(false);
  const [autoFitChanges, setAutoFitChanges] = useState<{ id: string; startIso: string; endIso: string; title: string }[]>([]);
  const [autoFitOverflow, setAutoFitOverflow] = useState(false);
  const [autoFitting, setAutoFitting] = useState(false);

  function scheduleMigrateResultClear(ms: number) {
    if (migrateResultClearRef.current) clearTimeout(migrateResultClearRef.current);
    migrateResultClearRef.current = setTimeout(() => {
      setMigrateResult(null);
      migrateResultClearRef.current = null;
    }, ms);
  }

  const fetchTasks = useCallback(async (opts?: { background?: boolean }) => {
    const silent = opts?.background === true;
    if (!silent) setLoading(true);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

    let startDate: Date, endDate: Date;
    if (view === "day") {
      startDate = startOfDay(currentDate);
      endDate = endOfDay(currentDate);
    } else if (view === "3days") {
      startDate = startOfDay(currentDate);
      endDate = endOfDay(addDays(currentDate, 2));
    } else if (view === "week") {
      startDate = startOfWeek(currentDate, { weekStartsOn: WEEK_STARTS_ON });
      endDate = endOfWeek(currentDate, { weekStartsOn: WEEK_STARTS_ON });
    } else {
      startDate = startOfWeek(startOfMonth(currentDate), { weekStartsOn: WEEK_STARTS_ON });
      endDate = endOfWeek(endOfMonth(currentDate), { weekStartsOn: WEEK_STARTS_ON });
    }

    try {
      const res = await fetch(
        `/api/tasks?startDate=${startDate.toISOString()}&endDate=${endDate.toISOString()}&tz=${encodeURIComponent(tz)}`
      );
      if (res.status === 401) { router.replace("/sign-in"); return; }
      if (res.ok) setTasks(await res.json());
    } finally {
      if (!silent) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, view, format(currentDate, "yyyy-MM-dd")]);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  // Auto-persiste o pilar para eventos de calendários mapeados que ainda não têm flowPillar salvo
  useEffect(() => {
    const toPatch = tasks.filter((t) => {
      if (t.isComplete || autoPillarPatchedRef.current.has(t.id)) return false;
      const expectedPillar = CALENDAR_PILLAR_OVERRIDES[t.calendarName ?? ""];
      return expectedPillar && t.pillar === expectedPillar;
    });
    if (toPatch.length === 0) return;
    toPatch.forEach((t) => autoPillarPatchedRef.current.add(t.id));
    toPatch.forEach((t) => {
      fetch(`/api/tasks/${t.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pillar: CALENDAR_PILLAR_OVERRIDES[t.calendarName ?? ""], calendarId: t.calendarId ?? "primary" }),
      }).catch(() => {});
    });
  }, [tasks]);

  useEffect(() => {
    fetch("/api/google-status")
      .then((r) => r.json())
      .then((data) => setGoogleConnected(data.connected === true))
      .catch(() => setGoogleConnected(false));
  }, []);

  useEffect(() => {
    const status = getPushStatus();
    setPushStatus(status);
    if (status === "granted") {
      getActiveSubscription().then((sub) => setPushActive(!!sub));
    }
  }, []);

  useEffect(() => {
    async function checkAndRecoverMigration() {
      try {
        const res = await fetch("/api/cron/migrate/status");
        if (!res.ok) return;
        const status = await res.json();
        setAutoMigrationStatus(status);

        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const todayKey = new Date().toLocaleDateString("sv-SE", { timeZone: tz });
        const alreadyCoveredToday =
          (status.state === "success" || status.state === "running") &&
          status.diagnostics?.targetDateKey === todayKey;

        if (!alreadyCoveredToday) {
          const migrateRes = await fetch("/api/cron/migrate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tz }),
          });
          if (migrateRes.ok) {
            const newStatusRes = await fetch("/api/cron/migrate/status");
            if (newStatusRes.ok) setAutoMigrationStatus(await newStatusRes.json());
            fetchTasks({ background: true });
          }
        }
      } catch {
        // falha silenciosa — não interrompe o uso do app
      }
    }
    checkAndRecoverMigration();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  function navigate(dir: "prev" | "next") {
    const delta = dir === "prev" ? -1 : 1;
    setCurrentDate((prev) => {
      const d = new Date(prev);
      if (view === "day") d.setDate(d.getDate() + delta);
      else if (view === "3days") d.setDate(d.getDate() + 3 * delta);
      else if (view === "week") d.setDate(d.getDate() + 7 * delta);
      else d.setMonth(d.getMonth() + delta);
      return d;
    });
  }

  function goToDate(date: Date) {
    setCurrentDate(date);
    setView("day");
    setSelectedTask(null);
    setEventAnchor(null);
  }

  function openEventCard(task: FlowTask, anchor: EventAnchorPoint) {
    setSelectedTask(task);
    setEventAnchor(anchor);
  }

  function closeEventCard() {
    setSelectedTask(null);
    setEventAnchor(null);
  }

  async function handleComplete(task: FlowTask, scope?: "this" | "thisAndFollowing" | "all") {
    const newComplete = !task.isComplete;
    const effectiveScope = scope ?? "this";
    // Optimistic update apenas para scope "this"; outros escopos afetam a série inteira — refetch após
    if (effectiveScope === "this") {
      setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, isComplete: newComplete } : t));
    }
    setPendingIds((p) => new Set(p).add(task.id));
    try {
      const body: Record<string, unknown> = {
        isComplete: newComplete,
        calendarId: task.calendarId ?? "primary",
      };
      if (newComplete && effectiveScope !== "this") body.completeScope = effectiveScope;
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        router.replace("/sign-in");
        return;
      }
      if (!res.ok) throw new Error("Failed to toggle completion");
      if (effectiveScope !== "this") await fetchTasks({ background: true });
    } catch {
      // Revert optimistic state when the server rejects the update.
      if (effectiveScope === "this") {
        setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, isComplete: task.isComplete } : t));
      }
      setMigrateResult("Não foi possível salvar. Verifique o acesso ao calendário.");
      scheduleMigrateResultClear(4_000);
    } finally {
      setPendingIds((p) => { const n = new Set(p); n.delete(task.id); return n; });
    }
  }

  async function handleCompleteDelegated(task: FlowTask) {
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isComplete: true,
          calendarId: task.calendarId ?? "primary",
        }),
      });
      if (!res.ok) throw new Error("Failed to complete");
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, isComplete: true } : t)));
      setDelegatedTasks((prev) => prev.filter((t) => t.id !== task.id));
      void fetchDelegated();
    } catch {
      setMigrateResult("Não foi possível salvar. Verifique o acesso ao calendário.");
      scheduleMigrateResultClear(4_000);
    }
  }

  async function handleCompleteStale(task: FlowTask) {
    setStaleGuestTasks((prev) => prev.filter((t) => t.id !== task.id));
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isComplete: true,
          calendarId: task.calendarId ?? "primary",
        }),
      });
      if (res.status === 401) {
        router.replace("/sign-in");
        return;
      }
      if (!res.ok) throw new Error("Failed to complete");
    } catch {
      setStaleGuestTasks((prev) =>
        [...prev, task].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
      );
      setMigrateResult("Não foi possível salvar. Verifique o acesso ao calendário.");
      scheduleMigrateResultClear(4_000);
    }
  }

  async function handleImportant(task: FlowTask, scope: "this" | "all" = "this") {
    const newImportant = !task.isImportant;
    setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, isImportant: newImportant } : t));
    setPendingIds((p) => new Set(p).add(task.id));
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isImportant: newImportant, calendarId: task.calendarId ?? "primary", scope }),
      });
      if (res.status === 401) {
        router.replace("/sign-in");
        return;
      }
      if (!res.ok) throw new Error("Failed to toggle important");
    } catch {
      setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, isImportant: task.isImportant } : t));
      setMigrateResult("Não foi possível salvar. Verifique o acesso ao calendário.");
      scheduleMigrateResultClear(4_000);
    } finally {
      setPendingIds((p) => { const n = new Set(p); n.delete(task.id); return n; });
    }
  }

  async function handleSetTag(task: FlowTask, tag: "O" | "E" | "D" | null, scope: "this" | "all" = "this") {
    const newCategory = tag === "O" ? "operational" : tag === "E" ? "strategic" : undefined;
    const newDelegable = tag === "D";
    setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, category: newCategory, isDelegable: newDelegable } : t));
    setPendingIds((p) => new Set(p).add(task.id));
    const calendarId = task.calendarId ?? "primary";
    try {
      for (const body of [
        { category: newCategory ?? null, calendarId, scope },
        { isDelegable: newDelegable, calendarId, scope },
      ]) {
        const res = await fetch(`/api/tasks/${task.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.status === 401) { router.replace("/sign-in"); return; }
        if (!res.ok) throw new Error("Failed");
      }
    } catch {
      setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, category: task.category, isDelegable: task.isDelegable } : t));
      setMigrateResult("Não foi possível salvar. Verifique o acesso ao calendário.");
      scheduleMigrateResultClear(4_000);
    } finally {
      setPendingIds((p) => { const n = new Set(p); n.delete(task.id); return n; });
    }
  }

  async function handleSetPillar(task: FlowTask, pillar: Pillar | null, scope: "this" | "all" = "this") {
    setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, pillar: pillar ?? undefined } : t));
    setPendingIds((p) => new Set(p).add(task.id));
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pillar, calendarId: task.calendarId ?? "primary", scope }),
      });
      if (res.status === 401) { router.replace("/sign-in"); return; }
      if (!res.ok) throw new Error("Failed");
    } catch {
      setTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, pillar: task.pillar } : t));
      setMigrateResult("Não foi possível salvar. Verifique o acesso ao calendário.");
      scheduleMigrateResultClear(4_000);
    } finally {
      setPendingIds((p) => { const n = new Set(p); n.delete(task.id); return n; });
    }
  }

  async function handleSave(data: CreateTaskInput | UpdateTaskInput) {
    if (editingTask) {
      const res = await fetch(`/api/tasks/${editingTask.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, calendarId: editingTask.calendarId ?? "primary" }),
      });
      if (!res.ok) throw new Error();
    } else {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error();
    }
    await fetchTasks();
  }

  async function handleDelete(task: FlowTask, scope: "this" | "thisAndFollowing" | "all" = "this") {
    closeEventCard();
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
    const calId = encodeURIComponent(task.calendarId ?? "primary");
    await fetch(`/api/tasks/${task.id}?calendarId=${calId}&deleteScope=${scope}`, { method: "DELETE" });
    await fetchTasks();
  }

  async function handleMove(task: FlowTask, newStart: Date, newEnd: Date) {
    // Optimistic update
    setTasks((prev) => prev.map((t) =>
      t.id === task.id
        ? { ...t, startTime: newStart.toISOString(), endTime: newEnd.toISOString() }
        : t
    ));
    setPendingIds((p) => new Set(p).add(task.id));
    try {
      await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startTime: newStart.toISOString(),
          endTime: newEnd.toISOString(),
          calendarId: task.calendarId ?? "primary",
        }),
      });
    } finally {
      setPendingIds((p) => { const n = new Set(p); n.delete(task.id); return n; });
      await fetchTasks();
    }
  }

  async function handleConflictReschedule(task: FlowTask, slot: { mins: number; startIso: string }) {
    const start = new Date(slot.startIso);
    const end = new Date(start.getTime() + slot.mins * 60_000);
    // Update otimista — mesmo padrão de handleMove
    setTasks((prev) => prev.map((t) =>
      t.id === task.id
        ? { ...t, startTime: start.toISOString(), endTime: end.toISOString() }
        : t
    ));
    setPendingIds((p) => new Set(p).add(task.id));
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          calendarId: task.calendarId ?? "primary",
          ...(task.isRecurring ? { scope: "this" } : {}),
        }),
      });
      if (!res.ok) {
        setMigrateResult("Não foi possível reagendar. Verifique o acesso ao calendário.");
        scheduleMigrateResultClear(4_000);
      }
    } finally {
      setPendingIds((p) => { const n = new Set(p); n.delete(task.id); return n; });
      await fetchTasks();
    }
  }

  async function handleInlineEdit(task: FlowTask, updates: UpdateTaskInput) {
    const calendarId = updates.targetCalendarId ?? updates.calendarId ?? task.calendarId ?? "primary";
    const { isImportant, isDelegable, category, pillar, delegateTo, ...baseUpdates } = updates;

    const patch = async (body: Record<string, unknown>) => {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, calendarId }),
      });
      if (!res.ok) {
        // Propaga o código de erro da API (ex.: "InsufficientCalendarPermission")
        // pra o popover conseguir mostrar uma mensagem específica em vez de genérica.
        const data = await res.json().catch(() => null);
        // `mensagem` = texto pronto pra pessoa (ex.: agenda só convidada).
        throw Object.assign(new Error(data?.error ?? "Failed to update event"), {
          mensagem: typeof data?.mensagem === "string" ? data.mensagem : undefined,
        });
      }
    };

    await patch(baseUpdates);

    if (isImportant !== undefined && isImportant !== task.isImportant) {
      await patch({ isImportant });
    }
    if (isDelegable !== undefined || category !== undefined) {
      const tagChanged =
        isDelegable !== task.isDelegable || category !== (task.category ?? null);
      if (tagChanged) {
        if (isDelegable !== undefined) await patch({ isDelegable });
        if (category !== undefined) await patch({ category });
      }
    }
    if (pillar !== undefined && pillar !== (task.pillar ?? null)) {
      await patch({ pillar });
    }
    // Delegação é um PATCH dedicado (grava em extendedProperties) — não entra no payload geral.
    if (delegateTo !== undefined) {
      await patch({ delegateTo, ...(updates.scope ? { scope: updates.scope } : {}) });
    }

    await fetchTasks();
  }

  function handleAutoFit() {
    const dateKey = format(currentDate, "yyyy-MM-dd");
    const { changes, overflow } = packDayEvents(tasks, dateKey);
    if (changes.length === 0) {
      setMigrateResult("Nada a reorganizar — nenhum conflito encontrado.");
      scheduleMigrateResultClear(4_000);
      return;
    }
    // Enriquecer com título para o modal
    const enriched = changes.map((c) => {
      const task = tasks.find((t) => t.id === c.id);
      return { ...c, title: task?.title ?? c.id };
    });
    setAutoFitChanges(enriched);
    setAutoFitOverflow(overflow);
    setAutoFitOpen(true);
  }

  async function confirmAutoFit() {
    setAutoFitting(true);
    // Update otimista
    setTasks((prev) =>
      prev.map((t) => {
        const change = autoFitChanges.find((c) => c.id === t.id);
        if (!change) return t;
        return { ...t, startTime: change.startIso, endTime: change.endIso };
      }),
    );
    setAutoFitOpen(false);
    try {
      await Promise.all(
        autoFitChanges.map((c) => {
          const task = tasks.find((t) => t.id === c.id);
          return fetch(`/api/tasks/${c.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              startTime: c.startIso,
              endTime: c.endIso,
              calendarId: task?.calendarId ?? "primary",
            }),
          });
        }),
      );
    } finally {
      setAutoFitting(false);
      await fetchTasks();
    }
  }

  async function handleManualMigration() {
    const fromDate = manualSourceDate.trim();
    const toDate = manualTargetDate.trim();
    if (!fromDate || !toDate) {
      setMigrateResult("Selecione data de origem e data de destino para migrar.");
      scheduleMigrateResultClear(4_000);
      return;
    }
    if (fromDate === toDate) {
      setMigrateResult("A origem e o destino não podem ser a mesma data.");
      scheduleMigrateResultClear(4_000);
      return;
    }

    setMigrating(true);
    setMigrateResult(null);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo";
      const payload = {
        fromDate,
        toDate,
        tz,
        includeCompleted: false,
        includeAllDay: migrationIncludeAllDay,
      };
      const res = await fetch("/api/cron/migrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        router.replace("/sign-in");
        return;
      }
      if (!res.ok) {
        const errMsg =
          typeof data.error === "string"
            ? `Erro ao migrar: ${data.error}`
            : "Erro ao migrar. Tente novamente.";
        setMigrateResult(errMsg);
        scheduleMigrateResultClear(errMsg.length > 80 ? 8_000 : 5_000);
        return;
      }

      const migrated = Number(data.migrated ?? 0);
      const skipped = Number(data.skipped ?? 0);
      const sourceDateKey = typeof data?.diagnostics?.sourceDateKey === "string"
        ? data.diagnostics.sourceDateKey
        : fromDate;
      const targetDateKey = typeof data?.diagnostics?.targetDateKey === "string"
        ? data.diagnostics.targetDateKey
        : toDate;
      const diagnosticsRaw = data?.diagnostics as MigrationDiagnosticsPayload | undefined;
      const { text, autoClearMs } = buildManualMigrationMessage(
        migrated,
        skipped,
        sourceDateKey,
        targetDateKey,
        diagnosticsRaw,
        data.details
      );
      setMigrateResult(text);
      scheduleMigrateResultClear(autoClearMs);
      if (migrated > 0 && sourceDateKey) {
        setTasks((prev) =>
          prev.filter((t) => format(new Date(t.startTime), "yyyy-MM-dd") !== sourceDateKey)
        );
      }
      await fetchTasks({ background: true });
      setMigrationMenuOpen(false);
      setTimeout(() => {
        void fetchTasks({ background: true });
      }, 2500);
    } catch {
      setMigrateResult("Erro ao migrar. Tente novamente.");
      scheduleMigrateResultClear(5_000);
    } finally {
      setMigrating(false);
    }
  }

  function openSearchResult(task: FlowTask) {
    const start = new Date(task.startTime);
    setCurrentDate(start);
    setView("day");
    setSelectedTask(task);
    setEventAnchor({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    setSearchOpen(false);
  }

  useEffect(() => {
    if (!selectedTask) return;
    const updated = tasks.find((t) => t.id === selectedTask.id);
    if (updated) setSelectedTask(updated);
  }, [selectedTask, tasks]);

  useEffect(() => {
    if (conflictPanelOpen && dayConflictTasks.length === 0) setConflictPanelOpen(false);
  }, [conflictPanelOpen, dayConflictTasks]);

  // Cache de busca por termo normalizado \u2014 evita refazer a mesma query ao voltar a uma letra.
  const searchCacheRef = useRef<Map<string, FlowTask[]>>(new Map());
  useEffect(() => {
    const term = searchQuery.trim();
    if (!term) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    const normalize = (s: string) =>
      s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const cacheKey = normalize(term);
    const cached = searchCacheRef.current.get(cacheKey);
    if (cached) {
      setSearchResults(cached);
      setSearching(false);
      return;
    }

    // Aborta o fetch anterior se uma tecla nova chegar antes da resposta.
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    const timeout = setTimeout(async () => {
      setSearching(true);
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const res = await fetch(
          `/api/tasks?q=${encodeURIComponent(term)}&limit=80&tz=${encodeURIComponent(tz)}`,
          { signal: controller.signal }
        );
        if (res.status === 401) {
          router.replace("/sign-in");
          return;
        }
        if (!res.ok) throw new Error("Failed to search events");
        const data: FlowTask[] = await res.json();
        const words = normalize(term).split(/\s+/).filter(Boolean);
        const filtered = data.filter((t) => {
          const hay = normalize(`${t.title ?? ""} ${t.description ?? ""}`);
          return words.every((w) => hay.includes(w));
        });
        const ordered = filtered.sort(
          (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
        );
        // Cache limitado pra n\u00e3o crescer sem controle numa sess\u00e3o longa de busca.
        if (searchCacheRef.current.size > 40) searchCacheRef.current.clear();
        searchCacheRef.current.set(cacheKey, ordered);
        if (normalize(searchQuery.trim()) === cacheKey) setSearchResults(ordered);
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setSearchResults([]);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 250);

    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [router, searchQuery]);

  useEffect(
    () => () => {
      if (migrateResultClearRef.current) clearTimeout(migrateResultClearRef.current);
    },
    []
  );

  useEffect(() => {
    if (!searchOpen) return;

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setSearchOpen(false);
    }

    function handleOutsideClick(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        !searchContainerRef.current?.contains(target) &&
        !searchDropdownRef.current?.contains(target)
      ) setSearchOpen(false);
    }

    window.addEventListener("keydown", handleEscape);
    window.addEventListener("mousedown", handleOutsideClick);
    return () => {
      window.removeEventListener("keydown", handleEscape);
      window.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [searchOpen]);

  useEffect(() => {
    if (!migrationMenuOpen) return;

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setMigrationMenuOpen(false);
    }

    function handleOutsideClick(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        !migrationMenuRef.current?.contains(target) &&
        !migrationButtonRef.current?.contains(target)
      ) setMigrationMenuOpen(false);
    }

    window.addEventListener("keydown", handleEscape);
    window.addEventListener("mousedown", handleOutsideClick);
    return () => {
      window.removeEventListener("keydown", handleEscape);
      window.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [migrationMenuOpen]);

  function openCreateForm(time?: Date) {
    setEditingTask(null);
    if (time) {
      const end = new Date(time);
      end.setHours(end.getHours() + 1);
      setFormDefaults({ startTime: time.toISOString(), endTime: end.toISOString() });
    } else {
      setFormDefaults({});
    }
    setShowForm(true);
  }

  function handleFileResult(parsed: ParsedEvent) {
    setEditingTask(null);
    setFormDefaults(parsed);
    setShowCapture(false);
    setShowForm(true);
  }

  function startEventQueue(events: ParsedEvent[]) {
    setEditingTask(null);
    setEventQueue(events);
    setQueueIndex(0);
    setQueueCreated(0);
    setQueueSkipped(0);
    setFormDefaults(events[0]);
    setShowForm(true);
  }

  function handleFileBatchResult(events: ParsedEvent[]) {
    startEventQueue(events);
    setShowCapture(false);
  }

  function handleVoiceBatchResult(events: ParsedEvent[]) {
    startEventQueue(events);
    setShowVoiceCapture(false);
  }

  function finishQueue(created: number, skipped: number) {
    setEventQueue([]);
    setQueueIndex(0);
    setShowForm(false);
    setEditingTask(null);
    setFormDefaults({});
    const parts = [`${created} ${created === 1 ? "evento criado" : "eventos criados"}`];
    if (skipped > 0) parts.push(`${skipped} ${skipped === 1 ? "pulado" : "pulados"}`);
    setMigrateResult(parts.join(", ") + ".");
    scheduleMigrateResultClear(4_000);
  }

  function advanceQueue(outcome: "created" | "skipped") {
    const created = outcome === "created" ? queueCreated + 1 : queueCreated;
    const skipped = outcome === "skipped" ? queueSkipped + 1 : queueSkipped;
    setQueueCreated(created);
    setQueueSkipped(skipped);
    const next = queueIndex + 1;
    if (next < eventQueue.length) {
      setQueueIndex(next);
      setFormDefaults(eventQueue[next]);
    } else {
      finishQueue(created, skipped);
    }
  }

  function cancelQueue() {
    const created = queueCreated;
    const skipped = queueSkipped + (eventQueue.length - queueIndex);
    finishQueue(created, skipped);
  }

  function handleVoiceResult(parsed: ParsedEvent) {
    setEditingTask(null);
    setFormDefaults(parsed);
    setShowVoiceCapture(false);
    setShowForm(true);
  }

  const VIEW_LABELS: Record<View, string> = {
    day: "Dia",
    "3days": "3 dias",
    week: "Semana",
    month: "Mês",
  };

  const dateLabel = (() => {
    if (view === "day") {
      const prefix = isToday(currentDate) ? "Hoje • " : "";
      return `${prefix}${format(currentDate, "EEEE, d 'de' MMMM", { locale: ptBR })}`;
    }
    if (view === "3days") {
      const end = addDays(currentDate, 2);
      return `${format(currentDate, "EEE, d MMM", { locale: ptBR })} — ${format(end, "EEE, d MMM", { locale: ptBR })}`;
    }
    if (view === "week") {
      const ws = startOfWeek(currentDate, { weekStartsOn: WEEK_STARTS_ON });
      const we = endOfWeek(currentDate, { weekStartsOn: WEEK_STARTS_ON });
      return `${format(ws, "d MMM")} — ${format(we, "d MMM", { locale: ptBR })}`;
    }
    return format(currentDate, "MMMM yyyy", { locale: ptBR });
  })();

  const overlayOpen = showForm || !!selectedTask || conflictPanelOpen;

  return (
    <div className="h-svh bg-[#202124] flex flex-col">
      {/* Banner: Google Calendar não conectado */}
      {googleConnected === false && (
        <div className="flex-shrink-0 bg-[#3c2a00] border-b border-[#fdd663]/30 px-4 py-2.5 flex items-center gap-3">
          <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#fdd663] flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
          <p className="text-xs text-[#fdd663] flex-1">Google Calendar não conectado.</p>
          <button
            onClick={() => signIn("google", { callbackUrl: "/today" })}
            className="text-xs font-medium text-[#fdd663] underline underline-offset-2 hover:text-yellow-300 whitespace-nowrap"
          >
            Conectar agora
          </button>
        </div>
      )}
      {/* Header */}
      <div className="flex-shrink-0 bg-[#202124] border-b border-[#3c4043] relative z-10">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-3 py-3">
          <div className="flex items-center w-full sm:w-auto min-w-0">
            <button onClick={() => navigate("prev")}
              className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full text-[#9aa0a6] hover:bg-[#2a2b2e] transition-colors">
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            <button onClick={() => setCurrentDate(new Date())} className="flex-1 sm:flex-none sm:w-56 min-w-0 text-center px-1">
              <p className="text-sm font-medium text-[#e8eaed] capitalize truncate">{dateLabel}</p>
            </button>

            <button onClick={() => navigate("next")}
              className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full text-[#9aa0a6] hover:bg-[#2a2b2e] transition-colors">
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-1.5 w-full sm:w-auto">
            {/* Calendário */}
            <button
              onClick={() => { setMode("calendar") }}
              className={`w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full transition-colors ${
                !inAlternateView
                  ? "bg-[#3c4043] text-[#e8eaed]"
                  : "text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e]"
              }`}
              aria-label="Calendário"
              title="Calendário"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </button>

            {/* Dashboard */}
            <button
              onClick={() => { setMode("dashboard") }}
              className={`w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full transition-colors ${
                showDashboard
                  ? "bg-[#3c4043] text-[#e8eaed]"
                  : "text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e]"
              }`}
              aria-label="Painel de desempenho"
              title="Painel de desempenho"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
            </button>

            {/* Cobrança */}
            <button
              onClick={() => setMode("cobranca")}
              className={`relative w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full transition-colors ${
                showCobranca
                  ? "bg-[#3c4043] text-[#e8eaed]"
                  : "text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e]"
              }`}
              aria-label="Cobrança de delegações"
              title="Cobrança de delegações"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
              </svg>
              {overdueDelegations > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-[#f28b82] text-[#202124] text-[9px] font-bold flex items-center justify-center">
                  {overdueDelegations}
                </span>
              )}
            </button>

            {/* API e MCP */}
            <button
              onClick={() => setMode("acesso")}
              className={`w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full transition-colors ${
                showAcesso
                  ? "bg-[#3c4043] text-[#e8eaed]"
                  : "text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e]"
              }`}
              aria-label="API e MCP"
              title="API e MCP — chaves e agendas compartilhadas"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z" />
              </svg>
            </button>

            {/* Revisão Semanal */}
            {(() => {
              const isFriday = new Date().getDay() === 5;
              return (
                <button
                  onClick={() => { setMode("weeklyReview") }}
                  className={`relative w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full transition-colors ${
                    showWeeklyReview
                      ? "bg-[#3c4043] text-[#e8eaed]"
                      : "text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e]"
                  }`}
                  aria-label="Revisão semanal"
                  title="Revisão semanal"
                >
                  <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
                  </svg>
                  {isFriday && !showWeeklyReview && (
                    <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-[#a78bfa]" />
                  )}
                </button>
              );
            })()}

            {/* Notificações Push */}
            <button
              ref={pushButtonRef}
              type="button"
              onClick={() => {
                if (pushButtonRef.current) {
                  const rect = pushButtonRef.current.getBoundingClientRect();
                  setPushModalPos({ top: rect.bottom + 8, right: window.innerWidth - rect.right });
                }
                setPushModalOpen((prev) => !prev);
              }}
              className={`w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full transition-colors ${
                pushActive
                  ? "text-[#8ab4f8] bg-[#8ab4f8]/10"
                  : "text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e]"
              }`}
              aria-label="Notificações"
              title="Notificações push"
            >
              {pushActive ? (
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="currentColor">
                  <path d="M12 22c1.1 0 2-.9 2-2h-4a2 2 0 002 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5S10.5 3.17 10.5 4v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/>
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                </svg>
              )}
            </button>

            {/* Migração (3 pontos) */}
            <div className="relative flex-shrink-0">
              <button
                ref={migrationButtonRef}
                type="button"
                onClick={() => {
                  if (!migrationMenuOpen && migrationButtonRef.current) {
                    const rect = migrationButtonRef.current.getBoundingClientRect();
                    setMigrationMenuPos({ top: rect.bottom + 8, right: window.innerWidth - rect.right });
                  }
                  setMigrationMenuOpen((prev) => !prev);
                }}
                className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e] transition-colors"
                aria-label="Ações avançadas"
                title="Ações avançadas"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 5.25a1.25 1.25 0 110-2.5 1.25 1.25 0 010 2.5zm0 8a1.25 1.25 0 110-2.5 1.25 1.25 0 010 2.5zm0 8a1.25 1.25 0 110-2.5 1.25 1.25 0 010 2.5z" />
                </svg>
              </button>

              {migrationMenuOpen && migrationMenuPos && createPortal(
                <div
                  ref={migrationMenuRef}
                  className="fixed w-72 rounded-lg border border-[#3c4043] bg-[#202124] shadow-xl shadow-black/40 p-3 z-[9999]"
                  style={{ top: migrationMenuPos.top, right: migrationMenuPos.right }}
                >
                  {/* Status da migração automática */}
                  <div className="mb-3 pb-3 border-b border-[#3c4043]">
                    <p className="text-xs font-medium text-[#9aa0a6] mb-1.5">Migração automática</p>
                    {!autoMigrationStatus || autoMigrationStatus.state === "idle" ? (
                      <p className="text-[11px] text-[#9aa0a6]">Ainda não executou desde o último boot.</p>
                    ) : autoMigrationStatus.state === "running" ? (
                      <div className="flex items-center gap-1.5 text-[11px] text-[#fdd663]">
                        <div className="w-2 h-2 rounded-full bg-[#fdd663] animate-pulse" />
                        Executando...
                      </div>
                    ) : autoMigrationStatus.state === "error" ? (
                      <div className="flex items-start gap-1.5 text-[11px] text-[#f28b82]">
                        <div className="w-2 h-2 mt-0.5 rounded-full bg-[#f28b82] flex-shrink-0" />
                        <span>Falhou: {autoMigrationStatus.error ?? "erro desconhecido"}</span>
                      </div>
                    ) : (
                      <div className="flex items-start gap-1.5 text-[11px] text-[#81c995]">
                        <div className="w-2 h-2 mt-0.5 rounded-full bg-[#81c995] flex-shrink-0" />
                        <span>
                          {autoMigrationStatus.migrated ?? 0} evento(s) migrado(s)
                          {autoMigrationStatus.finishedAt
                            ? ` · ${new Date(autoMigrationStatus.finishedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
                            : ""}
                        </span>
                      </div>
                    )}
                  </div>
                  <p className="text-xs font-medium text-[#e8eaed] mb-2">Migração manual</p>
                  <div className="space-y-2">
                    <label htmlFor="manual-migration-source" className="block text-[11px] text-[#9aa0a6]">
                      Origem
                    </label>
                    <input
                      id="manual-migration-source"
                      type="date"
                      value={manualSourceDate}
                      onChange={(event) => setManualSourceDate(event.target.value)}
                      className="h-8 w-full rounded-md border border-[#3c4043] bg-[#2a2b2e] px-2 text-[11px] text-[#e8eaed] outline-none focus:border-[#8ab4f8]"
                      aria-label="Data de origem da migração"
                    />
                    <label htmlFor="manual-migration-target" className="block text-[11px] text-[#9aa0a6]">
                      Destino
                    </label>
                    <input
                      id="manual-migration-target"
                      type="date"
                      value={manualTargetDate}
                      onChange={(event) => setManualTargetDate(event.target.value)}
                      className="h-8 w-full rounded-md border border-[#3c4043] bg-[#2a2b2e] px-2 text-[11px] text-[#e8eaed] outline-none focus:border-[#8ab4f8]"
                      aria-label="Data de destino da migração"
                    />
                    <label className="flex items-start gap-2 text-[11px] text-[#e8eaed] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={migrationIncludeAllDay}
                        onChange={(e) => setMigrationIncludeAllDay(e.target.checked)}
                        className="mt-0.5 rounded border-[#3c4043]"
                        aria-label="Incluir eventos de dia inteiro na migração"
                      />
                      <span>Incluir dia inteiro</span>
                    </label>
                    <button
                      onClick={handleManualMigration}
                      disabled={migrating || !manualSourceDate || !manualTargetDate || manualSourceDate === manualTargetDate}
                      title="Migrar tarefas conforme as opções marcadas entre origem e destino"
                      aria-label="Migrar tarefas entre as datas escolhidas"
                      className="w-full h-8 rounded-md border border-[#3c4043] text-xs font-medium text-[#e8eaed] hover:bg-[#2a2b2e] transition-colors disabled:opacity-40 disabled:hover:bg-transparent flex items-center justify-center"
                    >
                      {migrating
                        ? <div className="w-3.5 h-3.5 border-2 border-[#5f6368]/40 border-t-[#e8eaed] rounded-full animate-spin" />
                        : "Migrar"}
                    </button>
                    <p className="text-[10px] text-[#9aa0a6] leading-snug pt-1">
                      As opções definem o escopo da migração manual. O cron noturno continua migrando só tarefas com
                      horário, pendentes (sem verde) e sem dia inteiro.
                    </p>
                  </div>
                </div>,
                document.body
              )}
            </div>

            {/* Modal de Notificações Push */}
            {pushModalOpen && pushModalPos && typeof document !== "undefined" && createPortal(
              <>
                <div className="fixed inset-0 z-[4500]" onClick={() => setPushModalOpen(false)} />
                <div
                  className="fixed z-[4600] w-64 bg-[#2a2b2e] border border-[#3c4043] rounded-xl shadow-2xl p-4 space-y-3 text-sm"
                  style={{ top: pushModalPos.top, right: pushModalPos.right }}
                >
                  <p className="text-xs font-medium text-[#e8eaed]">Notificações Push</p>
                  {pushStatus === "unsupported" && (
                    <p className="text-[11px] text-[#9aa0a6] leading-snug">
                      Seu navegador não suporta notificações push. Use Chrome ou Safari (iOS 16.4+ com app na tela inicial).
                    </p>
                  )}
                  {pushStatus === "denied" && (
                    <p className="text-[11px] text-[#9aa0a6] leading-snug">
                      Notificações bloqueadas. Reative nas configurações do navegador e recarregue a página.
                    </p>
                  )}
                  {(pushStatus === "default" || (pushStatus === "granted" && !pushActive)) && (
                    <>
                      <p className="text-[11px] text-[#9aa0a6] leading-snug">
                        Receba alertas 10 minutos antes de cada evento, mesmo com o app em background.
                      </p>
                      <p className="text-[11px] text-[#9aa0a6] leading-snug">
                        📱 iPhone: abra no Safari → Compartilhar → &quot;Adicionar à Tela de Início&quot; antes de ativar.
                      </p>
                      <button
                        onClick={async () => {
                          const ok = await registerPush();
                          if (ok) {
                            setPushActive(true);
                            setPushStatus("granted");
                            setPushModalOpen(false);
                            setMigrateResult("Notificações ativadas!");
                          } else {
                            setMigrateResult("Não foi possível ativar as notificações. Verifique as permissões do navegador.");
                          }
                        }}
                        className="w-full py-2 rounded-lg bg-[#8ab4f8] text-[#202124] text-xs font-medium hover:bg-[#93bbf8] transition-colors"
                      >
                        Ativar notificações
                      </button>
                    </>
                  )}
                  {pushStatus === "granted" && pushActive && (
                    <>
                      <p className="text-[11px] text-[#9aa0a6] leading-snug">
                        Notificações ativas neste dispositivo. Você receberá alertas 10 min antes de cada evento.
                      </p>
                      <button
                        onClick={async () => {
                          const res = await fetch("/api/push/test", { method: "POST" });
                          const data = await res.json();
                          setPushModalOpen(false);
                          setMigrateResult(res.ok ? `Notificação de teste enviada para ${data.sent} dispositivo(s)!` : "Erro ao enviar teste.");
                        }}
                        className="w-full py-2 rounded-lg border border-[#3c4043] text-[#e8eaed] text-xs font-medium hover:bg-[#3c4043] transition-colors"
                      >
                        Enviar notificação de teste
                      </button>
                      <button
                        onClick={async () => {
                          await unregisterPush();
                          setPushActive(false);
                          setPushModalOpen(false);
                          setMigrateResult("Notificações desativadas neste dispositivo.");
                        }}
                        className="w-full py-2 rounded-lg border border-[#f28b82]/40 text-[#f28b82] text-xs font-medium hover:bg-[#f28b82]/10 transition-colors"
                      >
                        Desativar notificações
                      </button>
                    </>
                  )}
                </div>
              </>,
              document.body
            )}

            {/* Modal de confirmação — reorganizar dia */}
            {autoFitOpen && typeof document !== "undefined" && createPortal(
              <>
                <div className="fixed inset-0 z-[4800] bg-black/50" onClick={() => setAutoFitOpen(false)} />
                <div className="fixed inset-0 z-[4900] flex items-center justify-center p-4 pointer-events-none">
                  <div
                    className="w-full max-w-sm rounded-2xl border border-[#3c4043] bg-[#202124] shadow-2xl p-5 space-y-4 pointer-events-auto"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 className="text-base font-medium text-[#e8eaed]">Reorganizar eventos do dia</h3>
                    {autoFitOverflow && (
                      <div className="flex items-start gap-2 rounded-lg bg-[#fbbc04]/10 border border-[#fbbc04]/40 px-3 py-2">
                        <svg viewBox="0 0 24 24" className="w-4 h-4 flex-shrink-0 text-[#fbbc04] mt-0.5" fill="none" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                        </svg>
                        <p className="text-xs text-[#fbbc04] leading-snug">Alguns eventos ainda ultrapassam o fim do dia mesmo após o encurtamento máximo.</p>
                      </div>
                    )}
                    <div className="space-y-1.5 max-h-60 overflow-y-auto">
                      <p className="text-xs text-[#9aa0a6] mb-2">Alterações que serão feitas:</p>
                      {autoFitChanges.map((c) => (
                        <div key={c.id} className="flex items-baseline gap-2 text-xs text-[#e8eaed]">
                          <span className="truncate max-w-[9rem] text-[#9aa0a6] flex-shrink-0">{c.title}</span>
                          <span className="text-[#9aa0a6]">→</span>
                          <span className="font-medium tabular-nums">
                            {format(new Date(c.startIso), "HH:mm")}–{format(new Date(c.endIso), "HH:mm")}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setAutoFitOpen(false)}
                        className="h-8 px-4 rounded-lg text-xs text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e] transition-colors"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={confirmAutoFit}
                        className="h-8 px-4 rounded-lg bg-[#8ab4f8]/20 border border-[#8ab4f8]/40 text-xs text-[#8ab4f8] hover:bg-[#8ab4f8]/30 transition-colors"
                      >
                        Reorganizar
                      </button>
                    </div>
                  </div>
                </div>
              </>,
              document.body,
            )}

            {conflictPanelOpen && typeof document !== "undefined" && createPortal(
              <>
                <div className="fixed inset-0 z-[4800] bg-black/50" onClick={() => setConflictPanelOpen(false)} />
                <div className="fixed inset-0 z-[4900] flex items-center justify-center p-4 pointer-events-none">
                  <div
                    className="w-full max-w-sm rounded-2xl border border-[#3c4043] bg-[#202124] shadow-2xl p-5 space-y-4 pointer-events-auto"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div>
                      <h3 className="text-base font-medium text-[#e8eaed]">Horários em conflito</h3>
                      <p className="text-xs text-[#9aa0a6] mt-0.5">
                        {dayConflictTasks.length === 1
                          ? "1 evento com sobreposição de horário"
                          : `${dayConflictTasks.length} eventos com sobreposição de horário`}
                      </p>
                    </div>
                    {dayConflictTasks.length === 0 ? (
                      <p className="text-xs text-[#9aa0a6]">Nenhum conflito restante.</p>
                    ) : (
                      <div className="space-y-3 max-h-[60vh] overflow-y-auto">
                        {dayConflictTasks.map((task) => {
                          const suggestions = suggestFreeSlots(task.startTime, tasks, task.id);
                          const pending = pendingIds.has(task.id);
                          return (
                            <div key={task.id} className="rounded-lg border border-[#3c4043] bg-[#2a2b2e] px-3 py-2.5 space-y-2">
                              <div>
                                <p className="text-sm text-[#e8eaed] font-medium truncate">{task.title}</p>
                                <p className="text-xs text-[#9aa0a6]">
                                  {format(new Date(task.startTime), "HH:mm")}–{format(new Date(task.endTime), "HH:mm")}
                                  {task.calendarName ? ` · ${task.calendarName}` : ""}
                                </p>
                              </div>
                              {suggestions.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {suggestions.map((s) => (
                                    <button
                                      type="button"
                                      key={s.mins}
                                      disabled={pending}
                                      onClick={() => handleConflictReschedule(task, s)}
                                      className="px-2.5 py-1 rounded-lg bg-[#202124] border border-[#fbbc04]/30 text-xs text-[#fbbc04] hover:bg-[#fbbc04]/20 hover:border-[#fbbc04]/60 transition-colors disabled:opacity-50 cursor-pointer"
                                    >
                                      {s.label} · {format(new Date(s.startIso), "HH:mm")}
                                    </button>
                                  ))}
                                </div>
                              ) : (
                                <p className="text-xs text-[#9aa0a6]">Sem horários livres neste dia.</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="flex justify-end pt-1">
                      <button
                        type="button"
                        onClick={() => setConflictPanelOpen(false)}
                        className="h-8 px-4 rounded-lg text-xs text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e] transition-colors"
                      >
                        Fechar
                      </button>
                    </div>
                  </div>
                </div>
              </>,
              document.body,
            )}

            {/* Auto-fit: reorganizar eventos do dia */}
            <button
              type="button"
              onClick={handleAutoFit}
              disabled={autoFitting}
              className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2a2b2e] transition-colors disabled:opacity-40"
              aria-label="Reorganizar eventos do dia"
              title="Reorganizar eventos do dia"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 6h13M8 12h9M8 18h5" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 6l1.5 1.5L3 9" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l1.5 1.5L3 15" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 18l1.5 1.5L3 21" />
              </svg>
            </button>

            <button onClick={() => signOut({ callbackUrl: "/sign-in" })}
              className="w-8 h-8 flex-shrink-0 flex items-center justify-center text-[#9aa0a6] hover:text-[#e8eaed] transition-colors">
              <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
            </button>
          </div>
        </div>

        {/* Busca global */}
        <div className="px-3 pb-2.5">
          <div ref={searchContainerRef} className="relative">
            <label htmlFor="event-search" className="sr-only">Buscar eventos</label>
            <div className="h-10 rounded-lg border border-[#3c4043] bg-[#2a2b2e] flex items-center gap-2 px-3">
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#9aa0a6]" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z" />
              </svg>
              <input
                id="event-search"
                type="text"
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.target.value);
                  if (searchContainerRef.current) {
                    const rect = searchContainerRef.current.getBoundingClientRect();
                    setSearchDropdownPos({ top: rect.bottom + 8, left: rect.left, width: rect.width });
                  }
                  setSearchOpen(true);
                }}
                onFocus={() => {
                  if (searchContainerRef.current) {
                    const rect = searchContainerRef.current.getBoundingClientRect();
                    setSearchDropdownPos({ top: rect.bottom + 8, left: rect.left, width: rect.width });
                  }
                  setSearchOpen(true);
                }}
                placeholder="Buscar em todos os eventos"
                className="flex-1 bg-transparent text-sm text-[#e8eaed] placeholder:text-[#9aa0a6] outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSearchResults([]);
                    setSearchOpen(false);
                  }}
                  className="w-6 h-6 rounded-full text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#3c4043] transition-colors"
                  aria-label="Limpar busca"
                >
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 mx-auto" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>

            {searchOpen && searchQuery.trim() && searchDropdownPos && createPortal(
              <div
                ref={searchDropdownRef}
                className="fixed z-[9999] rounded-xl border border-[#3c4043] bg-[#202124] shadow-2xl shadow-black/40 overflow-hidden"
                style={{ top: searchDropdownPos.top, left: searchDropdownPos.left, width: searchDropdownPos.width }}
              >
                {searching ? (
                  <div className="px-4 py-5 text-sm text-[#9aa0a6] flex items-center gap-2">
                    <div className="w-4 h-4 border-2 border-[#8ab4f8]/30 border-t-[#8ab4f8] rounded-full animate-spin" />
                    Buscando eventos...
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="px-4 py-5 text-sm text-[#9aa0a6]">Nenhum evento encontrado.</div>
                ) : (
                  <div className="max-h-80 overflow-y-auto">
                    {searchResults.map((task) => (
                      <button
                        key={`${task.calendarId ?? "primary"}:${task.id}:${task.startTime}`}
                        type="button"
                        onClick={() => openSearchResult(task)}
                        className="w-full text-left px-4 py-3 border-b border-[#2f3133] last:border-b-0 hover:bg-[#2a2b2e] transition-colors"
                      >
                        <p className="text-sm font-medium text-[#e8eaed] truncate">{task.title}</p>
                        <p className="text-xs text-[#9aa0a6] mt-1">
                          {task.isAllDay
                            ? format(new Date(task.startTime), "dd/MM/yyyy", { locale: ptBR })
                            : format(new Date(task.startTime), "dd/MM/yyyy HH:mm", { locale: ptBR })}
                          {task.calendarName ? ` • ${task.calendarName}` : ""}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>,
              document.body
            )}
          </div>
        </div>

        {!inAlternateView && (
          <>
            {/* View switcher */}
            <div className="flex gap-1 px-3 pb-2.5">
              {(["day", "3days", "week", "month"] as View[]).map((v) => (
                <button key={v} onClick={() => setView(v)}
                  className={`flex-1 py-1.5 rounded-md text-xs font-medium transition-colors
                    ${view === v ? "bg-[#3c4043] text-[#e8eaed]" : "text-[#9aa0a6] hover:text-[#e8eaed]"}`}>
                  {VIEW_LABELS[v]}
                </button>
              ))}
            </div>

            {(view === "day" || view === "3days" || view === "week") && (
              <div className="px-3 pb-2.5">
                {view === "day" ? (
                  <div className="grid grid-cols-4 gap-1 rounded-md bg-[#2a2b2e] p-1 border border-[#3c4043]">
                    {(["list", "hyperfocus", "grid", "calendar"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setDayDisplayMode(m)}
                        className={`py-1.5 rounded text-xs font-medium transition-colors ${
                          dayDisplayMode === m ? "bg-[#3c4043] text-[#e8eaed]" : "text-[#9aa0a6] hover:text-[#e8eaed]"
                        }`}
                      >
                        {{ hyperfocus: "Favoritos", list: "Lista", grid: "Grade", calendar: "Agenda" }[m]}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1 rounded-md bg-[#2a2b2e] p-1 border border-[#3c4043]">
                    {(["list", "grid"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setMultiDayDisplayMode(m)}
                        className={`py-1.5 rounded text-xs font-medium transition-colors ${
                          multiDayDisplayMode === m ? "bg-[#3c4043] text-[#e8eaed]" : "text-[#9aa0a6] hover:text-[#e8eaed]"
                        }`}
                      >
                        {m === "list" ? "Lista" : "Grade"}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Dashboard */}
      {showDashboard && <DashboardView onBack={() => setMode("calendar")} />}

      {/* Revisão Semanal */}
      {showWeeklyReview && <WeeklyReviewView />}

      {/* API e MCP */}
      {showAcesso && <AcessoView />}

      {/* Cobrança */}
      {showCobranca && (
        <CobrancaView
          tasks={delegatedTasks}
          loading={delegatedLoading}
          onRefresh={fetchDelegated}
          onOpenTask={(task) => setSelectedTask(task)}
          onComplete={handleCompleteDelegated}
        />
      )}

      {/* Loading */}
      {!inAlternateView && loading && (
        <div className="flex justify-center items-center py-8">
          <div className="w-5 h-5 border-2 border-[#8ab4f8]/30 border-t-[#8ab4f8] rounded-full animate-spin" />
        </div>
      )}

      {/* Faixa: compromissos com participantes que ficaram em aberto (acima dos concluídos) */}
      {!inAlternateView && !loading && isViewingToday && (
        <div className="px-4 pt-2">
          <StaleGuestEventsPanel
            tasks={staleGuestTasks}
            onComplete={handleCompleteStale}
            onEdit={openEventCard}
          />
        </div>
      )}

      {/* Views */}
      {!inAlternateView && !loading && view === "day" && (
        <DayView tasks={tasks} currentDate={currentDate} pendingIds={pendingIds}
          onComplete={handleComplete} onEdit={openEventCard}
          onDelete={handleDelete} onTimeClick={openCreateForm} onMove={handleMove}
          onImportant={handleImportant}
          displayMode={dayDisplayMode}
          conflictIds={conflictIds}
          completedTodayTasks={isViewingToday ? completedTodayTasks : []}
          completedTodayIdSet={completedTodayIdSet}
          onConflictClick={() => setConflictPanelOpen(true)} />
      )}
      {!inAlternateView && !loading && view === "3days" && (
        <ThreeDayView tasks={tasks} currentDate={currentDate} pendingIds={pendingIds}
          onComplete={handleComplete} onEdit={openEventCard}
          onDelete={handleDelete} onTimeClick={openCreateForm} onDayClick={goToDate}
          onImportant={handleImportant}
          displayMode={multiDayDisplayMode}
          completedTodayTasks={isViewingToday ? completedTodayTasks : []}
          completedTodayIdSet={completedTodayIdSet} />
      )}
      {!inAlternateView && !loading && view === "week" && (
        <WeekView tasks={tasks} currentDate={currentDate} pendingIds={pendingIds}
          onComplete={handleComplete} onEdit={openEventCard}
          onDelete={handleDelete} onTimeClick={openCreateForm} onDayClick={goToDate}
          onImportant={handleImportant}
          displayMode={multiDayDisplayMode}
          completedTodayTasks={isViewingToday ? completedTodayTasks : []}
          completedTodayIdSet={completedTodayIdSet} />
      )}
      {!inAlternateView && !loading && view === "month" && (
        <MonthView tasks={tasks} currentDate={currentDate} onDayClick={goToDate}
          onEventClick={openEventCard} onComplete={handleComplete} onImportant={handleImportant}
          completedTodayTasks={isViewingToday ? completedTodayTasks : []}
          completedTodayIdSet={completedTodayIdSet} />
      )}

      {/* FAB — hidden in dashboard/projects/review mode */}
      {!inAlternateView && (
        <>
          {/* FAB arquivo/imagem/texto IA */}
          <button
            onClick={() => setShowCapture(true)}
            title="Criar evento por imagem, arquivo ou texto com IA"
            className={`fixed bottom-[9.5rem] right-4 w-14 h-14 rounded-full flex items-center justify-center active:scale-95 transition-transform backdrop-blur-md bg-[#4dd0e1]/30 border border-[#4dd0e1]/40 shadow-lg shadow-black/30 ${overlayOpen ? LAYERS.fabBehindOverlay : LAYERS.fab}`}
          >
            <svg viewBox="0 0 24 24" className="w-6 h-6 text-white" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.44 11.05l-9.19 9.19a5 5 0 01-7.07-7.07l9.19-9.19a3 3 0 014.24 4.24l-9.19 9.19a1 1 0 01-1.41-1.41l8.48-8.49" />
            </svg>
          </button>
          {/* FAB voz IA */}
          <button
            onClick={() => setShowVoiceCapture(true)}
            title="Criar evento por voz com IA"
            className={`fixed bottom-[5.5rem] right-4 w-14 h-14 rounded-full flex items-center justify-center active:scale-95 transition-transform backdrop-blur-md bg-[#a78bfa]/30 border border-[#a78bfa]/40 shadow-lg shadow-black/30 ${overlayOpen ? LAYERS.fabBehindOverlay : LAYERS.fab}`}
          >
            <svg viewBox="0 0 24 24" className="w-6 h-6 text-white" fill="currentColor">
              <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3zM19 13.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9.9-2.6z" />
            </svg>
          </button>
          {/* FAB criar evento */}
          <button onClick={() => openCreateForm()}
            className={`fixed bottom-6 right-4 w-14 h-14 rounded-full flex items-center justify-center active:scale-95 transition-transform backdrop-blur-md bg-[#8ab4f8]/30 border border-[#8ab4f8]/40 shadow-lg shadow-black/30 ${overlayOpen ? LAYERS.fabBehindOverlay : LAYERS.fab}`}>
            <svg viewBox="0 0 24 24" className="w-7 h-7 text-white" fill="none" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
          </button>
        </>
      )}

      {/* Toast migração */}
      {migrateResult && (
        <div
          className={`fixed top-20 left-1/2 -translate-x-1/2 ${LAYERS.toast} max-w-[min(420px,calc(100vw-32px))] bg-[#2a2b2e] border border-[#3c4043] text-[#e8eaed] text-sm px-4 py-3 rounded-md shadow-lg whitespace-pre-line text-left`}
          role="status"
        >
          {migrateResult}
        </div>
      )}

      {showVoiceCapture && (
        <VoiceCaptureModal
          onResult={handleVoiceResult}
          onMultipleResults={handleVoiceBatchResult}
          onClose={() => setShowVoiceCapture(false)}
        />
      )}

      {showCapture && (
        <FileCaptureModal
          onResult={handleFileResult}
          onMultipleResults={handleFileBatchResult}
          onClose={() => setShowCapture(false)}
        />
      )}

      {showForm && (
        <TaskForm
          key={eventQueue.length ? `queue-${queueIndex}` : "single"}
          task={editingTask}
          currentDate={currentDate.toISOString()}
          defaults={formDefaults}
          existingTasks={tasks}
          skipConflictValidation={dayDisplayMode === "hyperfocus"}
          queue={eventQueue.length > 1 ? { index: queueIndex, total: eventQueue.length } : undefined}
          onSkip={eventQueue.length > 1 ? () => advanceQueue("skipped") : undefined}
          onClose={eventQueue.length > 1 ? cancelQueue : () => { setShowForm(false); setEditingTask(null); setFormDefaults({}); }}
          onSave={async (data) => {
            await handleSave(data);
            if (eventQueue.length > 1) advanceQueue("created");
          }}
          onComplete={handleComplete}
        />
      )}

      {selectedTask && (
        <EventPopover
          task={selectedTask}
          anchor={eventAnchor}
          pending={pendingIds.has(selectedTask.id)}
          hasConflict={conflictIds.has(selectedTask.id)}
          existingTasks={tasks}
          onClose={closeEventCard}
          onSaveEdit={handleInlineEdit}
          onDelete={handleDelete}
          onToggleComplete={async (task, scope) => {
            await handleComplete(task, scope);
            if (!scope || scope === "this") closeEventCard();
          }}
          onToggleImportant={handleImportant}
          onSetTag={handleSetTag}
          onSetPillar={handleSetPillar}
        />
      )}
    </div>
  );
}
