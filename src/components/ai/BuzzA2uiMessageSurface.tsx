import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  A2uiSurface,
  type ReactCatalogComponent,
} from "@a2ui/react";
import {
  MessageProcessor,
  type A2uiMessage,
  type SurfaceModel,
} from "@a2ui/web_core/v0_9";
import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import {
  normalizeA2uiEnvelopes,
  type A2uiActionEventPayload,
} from "../../lib/a2uiProtocol";
import { buzzA2uiCatalog } from "./a2uiCatalog";

interface BuzzA2uiErrorBoundaryProps {
  resetKey: string;
  children: React.ReactNode;
}

interface BuzzA2uiErrorBoundaryState {
  hasError: boolean;
}

class BuzzA2uiErrorBoundary extends Component<
  BuzzA2uiErrorBoundaryProps,
  BuzzA2uiErrorBoundaryState
> {
  constructor(props: BuzzA2uiErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): BuzzA2uiErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: BuzzA2uiErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch() {
    // Isolate malformed generative UI trees so the chat thread never crashes
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="mt-2.5 flex items-center justify-between gap-2.5 rounded-xl border border-amber-200/85 dark:border-amber-500/25 bg-amber-50/75 dark:bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="truncate">Interactive view could not render cleanly.</span>
          </span>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false })}
            className="text-[11px] font-semibold underline underline-offset-2 shrink-0 cursor-pointer hover:opacity-80"
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface BuzzA2uiMessageSurfaceProps {
  messageId: string;
  a2uiMessages: readonly unknown[];
  isStreaming?: boolean;
  isExecuting?: boolean;
  actionApplied?: boolean;
  statusNotice?: { tone: "success" | "error" | "info"; text: string } | null;
  onAction?: (payload: A2uiActionEventPayload) => void;
  onActionForMessage?: (messageId: string, payload: A2uiActionEventPayload) => void;
}

export const BuzzA2uiMessageSurface: React.FC<BuzzA2uiMessageSurfaceProps> = React.memo(({
  messageId,
  a2uiMessages,
  isStreaming = false,
  isExecuting = false,
  actionApplied = false,
  statusNotice = null,
  onAction,
  onActionForMessage,
}) => {
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onActionForMessageRef = useRef(onActionForMessage);
  onActionForMessageRef.current = onActionForMessage;

  const [dismissedSurfaces, setDismissedSurfaces] = useState<Set<string>>(
    () => new Set()
  );
  const [surfaceList, setSurfaceList] = useState<
    SurfaceModel<ReactCatalogComponent>[]
  >([]);
  const [processorError, setProcessorError] = useState<string | null>(null);

  const normalizedEnvelopes = useMemo(
    () => normalizeA2uiEnvelopes(a2uiMessages, `buzz_${messageId}`),
    [a2uiMessages, messageId]
  );

  const serializedEnvelopes = useMemo(
    () => normalizedEnvelopes.map((env) => JSON.stringify(env)),
    [normalizedEnvelopes]
  );

  const processorRef = useRef<MessageProcessor<ReactCatalogComponent> | null>(null);
  const unsubsRef = useRef<Array<{ unsubscribe: () => void }>>([]);
  const processedSerializedRef = useRef<string[]>([]);

  const syncSurfaceList = useCallback((proc: MessageProcessor<ReactCatalogComponent>) => {
    setSurfaceList(Array.from(proc.model.surfacesMap.values()));
  }, []);

  const destroyProcessor = useCallback(() => {
    for (const sub of unsubsRef.current) {
      try {
        sub.unsubscribe();
      } catch {}
    }
    unsubsRef.current = [];
    processorRef.current = null;
    processedSerializedRef.current = [];
  }, []);

  const createProcessor = useCallback(() => {
    destroyProcessor();
    const proc = new MessageProcessor<ReactCatalogComponent>(
      [buzzA2uiCatalog],
      async (action) => {
        const name = String(action.name || "").trim();
        const surfaceId = String(action.surfaceId || `buzz_${messageId}`);
        const lower = name.toLowerCase().replace(/[\s-]+/g, "_");
        if (
          lower === "dismiss" ||
          lower === "close" ||
          lower === "delete_surface" ||
          lower === "cancel"
        ) {
          setDismissedSurfaces((prev) => {
            const next = new Set(prev);
            next.add(surfaceId);
            return next;
          });
        }
        const payload: A2uiActionEventPayload = {
          name,
          surfaceId,
          sourceComponentId: action.sourceComponentId,
          timestamp: action.timestamp,
          context:
            action.context && typeof action.context === "object"
              ? { ...action.context }
              : {},
        };
        if (onActionForMessageRef.current) {
          onActionForMessageRef.current(messageId, payload);
        } else {
          onActionRef.current?.(payload);
        }
      },
      {
        version: "v0.9",
        reportErrorsOnly: true,
      }
    );

    const unsubCreated = proc.model.onSurfaceCreated.subscribe(() => {
      syncSurfaceList(proc);
    });
    const unsubDeleted = proc.model.onSurfaceDeleted.subscribe(() => {
      syncSurfaceList(proc);
    });

    unsubsRef.current = [unsubCreated, unsubDeleted];
    processorRef.current = proc;
    return proc;
  }, [destroyProcessor, messageId, syncSurfaceList]);

  useEffect(() => {
    createProcessor();
    return () => {
      destroyProcessor();
    };
  }, [createProcessor, destroyProcessor]);

  useEffect(() => {
    if (normalizedEnvelopes.length === 0) {
      setSurfaceList([]);
      setProcessorError(null);
      return;
    }

    const prev = processedSerializedRef.current;
    const isExactMatch =
      prev.length === serializedEnvelopes.length &&
      prev.every((item, idx) => item === serializedEnvelopes[idx]);
    if (isExactMatch) return;

    // Check if incoming envelopes strictly append to already-processed envelopes;
    // if streaming mutated or replaced an earlier envelope, recreate the processor cleanly.
    const isAppendOnly =
      prev.length > 0 &&
      serializedEnvelopes.length > prev.length &&
      prev.every((item, idx) => item === serializedEnvelopes[idx]);

    const proc = isAppendOnly && processorRef.current ? processorRef.current : createProcessor();
    const startIdx = isAppendOnly ? prev.length : 0;
    const batch = normalizedEnvelopes.slice(startIdx);

    if (batch.length > 0) {
      try {
        proc.processMessages(batch as unknown as A2uiMessage[]);
        processedSerializedRef.current = serializedEnvelopes;
        setProcessorError(null);
        syncSurfaceList(proc);
      } catch (err: any) {
        if (!isStreaming) {
          setProcessorError(
            String(err?.message || "Unable to render generated interface.")
          );
        }
      }
    }
  }, [normalizedEnvelopes, serializedEnvelopes, isStreaming, createProcessor, syncSurfaceList]);

  const visibleSurfaces = surfaceList.filter(
    (s) => !dismissedSurfaces.has(s.id)
  );

  if (visibleSurfaces.length === 0) {
    if (processorError && !isStreaming) {
      return (
        <div
          role="alert"
          className="mt-2.5 flex items-center gap-2 rounded-xl border border-amber-200/85 dark:border-amber-500/25 bg-amber-50/75 dark:bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="[overflow-wrap:anywhere]">{processorError}</span>
        </div>
      );
    }
    return null;
  }

  return (
    <BuzzA2uiErrorBoundary resetKey={`${messageId}:${serializedEnvelopes.length}`}>
      <div
        data-no-chat-select="true"
        data-testid={`buzz-a2ui-container-${messageId}`}
        className="mt-3 w-full min-w-0 max-w-full overflow-x-hidden space-y-2.5"
      >
        {visibleSurfaces.map((surface) => (
          <div
            key={surface.id}
            className="w-full min-w-0 max-w-full overflow-x-hidden"
          >
            <A2uiSurface surface={surface} />
          </div>
        ))}

        {isExecuting ? (
          <div className="flex items-center gap-2 px-1 py-1 text-slate-500 dark:text-slate-400 text-xs font-medium">
            <RefreshCw size={13} className="animate-spin shrink-0" />
            <span>Applying update...</span>
          </div>
        ) : null}

        {actionApplied ? (
          <div className="flex items-center gap-1.5 px-1 py-0.5 text-emerald-600 dark:text-emerald-400 text-xs font-medium">
            <CheckCircle2 size={13} className="shrink-0" />
            <span>Applied to live store</span>
          </div>
        ) : null}

        {statusNotice ? (
          <div
            role="status"
            className={`flex items-center gap-1.5 px-1 py-0.5 text-xs font-medium [overflow-wrap:anywhere] ${
              statusNotice.tone === "error"
                ? "text-rose-600 dark:text-rose-400"
                : statusNotice.tone === "success"
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-slate-500 dark:text-slate-400"
            }`}
          >
            {statusNotice.tone === "success" || statusNotice.tone === "info" ? (
              <CheckCircle2 size={13} className="shrink-0" />
            ) : null}
            <span>{statusNotice.text}</span>
          </div>
        ) : null}

        {isStreaming ? (
          <div className="text-[11px] text-slate-400 dark:text-slate-500 px-1">
            Building interface...
          </div>
        ) : null}
      </div>
    </BuzzA2uiErrorBoundary>
  );
});
