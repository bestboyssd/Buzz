import React, { Component, useEffect, useMemo, useRef, useState } from "react";
import {
  A2uiSurface,
  type ReactCatalogComponent,
} from "@a2ui/react";
import {
  MessageProcessor,
  type A2uiMessage,
  type SurfaceModel,
} from "@a2ui/web_core/v0_9";
import { CheckCircle2, RefreshCw } from "lucide-react";
import {
  normalizeA2uiEnvelopes,
  type A2uiActionEventPayload,
} from "../../lib/a2uiProtocol";
import { buzzA2uiCatalog } from "./a2uiCatalog";

interface BuzzA2uiErrorBoundaryProps {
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

  componentDidCatch() {
    // Isolate malformed generative UI trees so the chat thread never crashes
  }

  render() {
    if (this.state.hasError) {
      return null;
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
  onAction: (payload: A2uiActionEventPayload) => void;
}

export const BuzzA2uiMessageSurface: React.FC<BuzzA2uiMessageSurfaceProps> = ({
  messageId,
  a2uiMessages,
  isStreaming = false,
  isExecuting = false,
  actionApplied = false,
  statusNotice = null,
  onAction,
}) => {
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;

  const [dismissedSurfaces, setDismissedSurfaces] = useState<Set<string>>(
    () => new Set()
  );
  const [surfaceList, setSurfaceList] = useState<
    SurfaceModel<ReactCatalogComponent>[]
  >([]);

  const normalizedEnvelopes = useMemo(
    () => normalizeA2uiEnvelopes(a2uiMessages, `buzz_${messageId}`),
    [a2uiMessages, messageId]
  );

  const processorRef = useRef<MessageProcessor<ReactCatalogComponent> | null>(null);
  const processedCountRef = useRef<number>(0);
  const lastFingerprintRef = useRef<string>("");

  const syncSurfaceList = (proc: MessageProcessor<ReactCatalogComponent>) => {
    setSurfaceList(Array.from(proc.model.surfacesMap.values()));
  };

  useEffect(() => {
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
        onActionRef.current({
          name,
          surfaceId,
          sourceComponentId: action.sourceComponentId,
          timestamp: action.timestamp,
          context:
            action.context && typeof action.context === "object"
              ? { ...action.context }
              : {},
        });
      },
      {
        version: "v0.9",
        reportErrorsOnly: true,
      }
    );

    processorRef.current = proc;
    processedCountRef.current = 0;
    lastFingerprintRef.current = "";

    const unsubCreated = proc.model.onSurfaceCreated.subscribe(() => {
      syncSurfaceList(proc);
    });
    const unsubDeleted = proc.model.onSurfaceDeleted.subscribe(() => {
      syncSurfaceList(proc);
    });

    return () => {
      unsubCreated.unsubscribe();
      unsubDeleted.unsubscribe();
      processorRef.current = null;
      processedCountRef.current = 0;
    };
  }, [messageId]);

  useEffect(() => {
    const proc = processorRef.current;
    if (!proc || normalizedEnvelopes.length === 0) return;

    const fingerprint = JSON.stringify(normalizedEnvelopes);
    if (fingerprint === lastFingerprintRef.current) return;

    // If new envelopes were appended during streaming, process only the delta;
    // otherwise replay cleanly onto the processor.
    const startIdx =
      processedCountRef.current > 0 &&
      normalizedEnvelopes.length >= processedCountRef.current
        ? processedCountRef.current
        : 0;

    const batch = normalizedEnvelopes.slice(startIdx);
    if (batch.length > 0) {
      try {
        proc.processMessages(batch as unknown as A2uiMessage[]);
        processedCountRef.current = normalizedEnvelopes.length;
        lastFingerprintRef.current = fingerprint;
        syncSurfaceList(proc);
      } catch {
        // Ignore transient partial envelopes while streaming
      }
    }
  }, [normalizedEnvelopes, messageId]);

  const visibleSurfaces = surfaceList.filter(
    (s) => !dismissedSurfaces.has(s.id)
  );

  if (visibleSurfaces.length === 0) {
    return null;
  }

  return (
    <BuzzA2uiErrorBoundary>
      <div
        data-no-chat-select="true"
        data-testid={`buzz-a2ui-container-${messageId}`}
        className="mt-3 w-full min-w-0 max-w-full overflow-x-hidden space-y-2"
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
            Preparing options...
          </div>
        ) : null}
      </div>
    </BuzzA2uiErrorBoundary>
  );
};
