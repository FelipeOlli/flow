"use client";

import { useState } from "react";
import { format } from "date-fns";
import { FlowTask } from "@/types/task";
import { EventAnchorPoint } from "./EventPopover";

interface StaleGuestEventsPanelProps {
  tasks: FlowTask[];
  onComplete: (task: FlowTask) => void;
  onEdit: (task: FlowTask, anchor: EventAnchorPoint) => void;
  className?: string;
}

function anchorFromElement(el: HTMLElement): EventAnchorPoint {
  const rect = el.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

export function StaleGuestEventsPanel({ tasks, onComplete, onEdit, className = "" }: StaleGuestEventsPanelProps) {
  const [collapsed, setCollapsed] = useState(true);

  if (tasks.length === 0) return null;

  return (
    <div className={`rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 ${className}`}>
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center gap-2"
        aria-expanded={!collapsed}
      >
        <p className="text-sm font-semibold text-amber-400">
          ⚠ {tasks.length} {tasks.length === 1 ? "compromisso" : "compromissos"} com participantes em aberto
        </p>
        <div className="flex-1 h-px bg-amber-500/30" />
        <span className="text-xs text-[#9aa0a6]">dias anteriores</span>
        <svg
          viewBox="0 0 24 24"
          className={`w-3.5 h-3.5 text-amber-400 flex-shrink-0 transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`}
          fill="none" stroke="currentColor" strokeWidth={2.5}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {!collapsed && (
        <div className="space-y-1 mt-2">
          {tasks.map((task) => (
            <div
              key={task.id}
              className="flex items-center gap-2 px-2 py-1 rounded border border-[#3c4043] bg-[#202124]/60"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onComplete(task);
                }}
                className="w-4 h-4 rounded-full border border-[#5f6368] flex-shrink-0 hover:border-emerald-500"
                aria-label="Marcar como concluído"
                title="Concluir evento"
              />
              <span className="text-xs text-[#9aa0a6] font-mono w-[72px] flex-shrink-0">
                {format(new Date(task.startTime), "dd/MM HH:mm")}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(task, anchorFromElement(e.currentTarget));
                }}
                className="flex-1 min-w-0 text-left text-sm text-[#e8eaed] truncate hover:text-white"
                title={task.title}
              >
                {task.title}
              </button>
              <span className="text-[10px] text-[#9aa0a6] flex-shrink-0">
                {task.attendees?.length ?? 0} conv.
              </span>
              {task.calendarName && (
                <span className="text-[10px] text-[#9aa0a6] truncate max-w-[120px] hidden sm:inline">
                  {task.calendarName}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
