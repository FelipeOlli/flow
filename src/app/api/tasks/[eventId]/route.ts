import { auth } from "@/auth";
import {
  updateEvent,
  markEventComplete,
  markEventIncomplete,
  markEventImportant,
  markEventUnimportant,
  markEventDelegable,
  markEventUndelegable,
  setEventDelegate,
  setEventCategory,
  setEventPillar,
  deleteEvent,
  moverEventoParaAgenda,
  listWritableCalendars,
  updateEventRsvp,
  getEventById,
  ErroAgendaConvidada,
} from "@/lib/google-calendar";
import { getValidAccessToken } from "@/lib/token-store";
import { extractErrorReason, extractErrorStatus } from "@/lib/migration";
import { NextRequest, NextResponse } from "next/server";
import { UpdateTaskInput } from "@/types/task";

type Params = Promise<{ eventId: string }>;

export async function PATCH(req: NextRequest, context: { params: Params }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const accessToken = await getValidAccessToken();
  if (!accessToken) return NextResponse.json({ error: "GoogleCalendarNotConnected" }, { status: 503 });

  const { eventId } = await context.params;

  try {
    const body: UpdateTaskInput = await req.json();
    const calendarId = body.calendarId ?? "primary";
    const targetCalendarId = body.targetCalendarId ?? calendarId;
    const attendanceStatus = body.attendanceStatus;
    const tz = process.env.DEFAULT_TIMEZONE ?? "America/Sao_Paulo";
    const userEmail = process.env.AUTH_USER_EMAIL ?? undefined;

    const markerScope = (body.scope === "all" ? "all" : "this") as "this" | "all";
    const updateScope = (body.scope ?? "this") as "this" | "thisAndFollowing" | "all";
    const rsvpScope = (body.scope === "all" ? "all" : "this") as "this" | "all";

    let task;
    if (body.isComplete === true) {
      const completeScope = body.completeScope ?? "this";
      task = await markEventComplete(accessToken, eventId, calendarId, completeScope);
    } else if (body.isComplete === false) {
      task = await markEventIncomplete(accessToken, eventId, calendarId);
    } else if (body.isImportant === true) {
      task = await markEventImportant(accessToken, eventId, calendarId, markerScope);
    } else if (body.isImportant === false) {
      task = await markEventUnimportant(accessToken, eventId, calendarId, markerScope);
    } else if (body.isDelegable === true) {
      task = await markEventDelegable(accessToken, eventId, calendarId, markerScope);
    } else if (body.isDelegable === false) {
      task = await markEventUndelegable(accessToken, eventId, calendarId, markerScope);
    } else if (body.delegateTo !== undefined) {
      task = await setEventDelegate(accessToken, eventId, calendarId, body.delegateTo, markerScope);
    } else if (body.category !== undefined) {
      task = await setEventCategory(accessToken, eventId, calendarId, body.category, markerScope);
    } else if (body.pillar !== undefined) {
      task = await setEventPillar(accessToken, eventId, calendarId, body.pillar, markerScope);
    } else {
      const hasUpdateFields =
        body.title !== undefined ||
        body.startTime !== undefined ||
        body.endTime !== undefined ||
        body.description !== undefined ||
        body.location !== undefined ||
        body.attendees !== undefined ||
        body.recurrence !== undefined ||
        body.removeRecurrence !== undefined ||
        body.reminderMinutes !== undefined;

      if (targetCalendarId !== calendarId) {
        // Editar antes de mover: o id devolvido pelo events.move() para uma
        // instância de evento recorrente não é resolvível via PATCH no
        // calendário de destino (404). Editando primeiro no calendário de
        // origem (id sempre válido) e movendo por último, evitamos depender
        // desse id intermediário.
        const edited = hasUpdateFields
          ? await updateEvent(accessToken, eventId, body, tz, calendarId, updateScope)
          : null;
        // O nome da agenda de destino vem junto — o `mapEvent` precisa dele
        // pra devolver o `calendarName` do evento movido.
        const destino = (await listWritableCalendars(accessToken)).find(
          (c) => c.id === targetCalendarId
        );
        const movido = await moverEventoParaAgenda(
          accessToken,
          edited?.id ?? eventId,
          calendarId,
          targetCalendarId,
          updateScope === "all" ? "todas" : updateScope === "thisAndFollowing" ? "seguintes" : "esta",
          { nome: destino?.name, cor: destino?.bgColor },
          tz
        );
        task = attendanceStatus
          ? await updateEventRsvp(
              accessToken,
              movido.id,
              targetCalendarId,
              attendanceStatus,
              userEmail,
              rsvpScope
            )
          : movido;
      } else {
        const edited = hasUpdateFields
          ? await updateEvent(accessToken, eventId, body, tz, calendarId, updateScope)
          : null;
        if (attendanceStatus) {
          task = await updateEventRsvp(
            accessToken,
            edited?.id ?? eventId,
            calendarId,
            attendanceStatus,
            userEmail,
            rsvpScope
          );
        } else {
          task = edited ?? (await getEventById(accessToken, eventId, calendarId));
        }
      }
    }
    return NextResponse.json(task);
  } catch (err) {
    console.error("[API tasks PATCH]", eventId, extractErrorReason(err), err);
    if (err instanceof ErroAgendaConvidada) {
      return NextResponse.json({ error: err.codigo, mensagem: err.message }, { status: 409 });
    }
    const googleStatus = extractErrorStatus(err);
    // 403 do Google costuma indicar calendário compartilhado só como leitor
    // (ex.: TI CF Contabilidade) — sem permissão de escrita para editar o evento.
    const error = googleStatus === 403 ? "InsufficientCalendarPermission" : "Failed to update task";
    return NextResponse.json({ error }, { status: googleStatus === 403 ? 403 : 500 });
  }
}

export async function DELETE(req: NextRequest, context: { params: Params }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const accessToken = await getValidAccessToken();
  if (!accessToken) return NextResponse.json({ error: "GoogleCalendarNotConnected" }, { status: 503 });

  const { eventId } = await context.params;
  const calendarId = req.nextUrl.searchParams.get("calendarId") ?? "primary";
  const scopeParam = req.nextUrl.searchParams.get("deleteScope") ?? "this";
  const scope = (["this", "thisAndFollowing", "all"].includes(scopeParam)
    ? scopeParam
    : "this") as "this" | "thisAndFollowing" | "all";

  try {
    await deleteEvent(accessToken, eventId, calendarId, scope);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    console.error("[API tasks DELETE]", eventId, extractErrorReason(err), err);
    const googleStatus = extractErrorStatus(err);
    const error = googleStatus === 403 ? "InsufficientCalendarPermission" : "Failed to delete task";
    return NextResponse.json({ error }, { status: googleStatus === 403 ? 403 : 500 });
  }
}
