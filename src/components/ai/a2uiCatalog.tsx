import React, { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import {
  createComponentImplementation,
  type ReactCatalogComponent,
} from "@a2ui/react";
import { Catalog, CommonSchemas } from "@a2ui/web_core/v0_9";
import {
  ButtonApi,
  CardApi,
  CheckBoxApi,
  ChoicePickerApi,
  ColumnApi,
  DateTimeInputApi,
  DividerApi,
  ImageApi,
  ListApi,
  ModalApi,
  RowApi,
  SliderApi,
  TabsApi,
  TextApi,
  TextFieldApi,
  V09_SPEC_FUNCTIONS,
} from "@a2ui/web_core/v0_9/basic_catalog";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Folder,
  Heart,
  HelpCircle,
  Home,
  Image as ImageIcon,
  IndianRupee,
  Info,
  Lock,
  Mail,
  MapPin,
  Menu,
  MoreHorizontal,
  MoreVertical,
  Package,
  Paperclip,
  Pause,
  Phone,
  Play,
  Plus,
  PlusCircle,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Send,
  Settings,
  Share2,
  ShoppingCart,
  Sparkles,
  Square,
  Star,
  Store,
  Tag,
  Trash2,
  TrendingUp,
  Unlock,
  Upload,
  User,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from "lucide-react";
import { BUZZ_A2UI_CATALOG_ID, MAX_A2UI_CHOICE_OPTIONS } from "../../lib/a2uiProtocol";
import { isPerformanceModeEnabled } from "../../lib/utils";
import { BuzzChart } from "./a2uiChartComponents";
import { createBuzzRichComponents } from "./a2uiRichComponents";

type ChildToken = string | { id: string; basePath?: string };

function renderChildToken(
  token: ChildToken | undefined | null,
  buildChild: (id: string, basePath?: string) => React.ReactNode
): React.ReactNode {
  if (!token) return null;
  if (typeof token === "string") {
    return buildChild(token);
  }
  if (typeof token === "object" && typeof token.id === "string") {
    return buildChild(token.id, token.basePath);
  }
  return null;
}

function renderChildList(
  tokens: unknown,
  buildChild: (id: string, basePath?: string) => React.ReactNode
): React.ReactNode {
  if (!Array.isArray(tokens)) return null;
  return tokens.map((item, idx) => {
    const token = item as ChildToken;
    const key =
      typeof token === "string"
        ? `${token}_${idx}`
        : `${token?.id || "child"}_${token?.basePath || ""}_${idx}`;
    return (
      <React.Fragment key={key}>
        {renderChildToken(token, buildChild)}
      </React.Fragment>
    );
  });
}

function justifyToClass(justify?: string): string {
  switch (justify) {
    case "center":
      return "justify-center";
    case "end":
      return "justify-end";
    case "spaceBetween":
      return "justify-between";
    case "spaceAround":
      return "justify-around";
    case "spaceEvenly":
      return "justify-evenly";
    case "stretch":
      return "justify-stretch";
    default:
      return "justify-start";
  }
}

function alignToClass(align?: string): string {
  switch (align) {
    case "center":
      return "items-center";
    case "end":
      return "items-end";
    case "stretch":
      return "items-stretch";
    default:
      return "items-start";
  }
}

function renderInlineEmphasis(text: string): React.ReactNode {
  const parts = String(text || "").split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong
          key={i}
          className="font-semibold text-slate-950 dark:text-white"
        >
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

const ICON_MAP: Record<
  string,
  React.ComponentType<{ size?: number; className?: string }>
> = {
  accountCircle: User,
  add: Plus,
  plusCircle: PlusCircle,
  arrowBack: ArrowLeft,
  arrowForward: ArrowRight,
  attachFile: Paperclip,
  calendarToday: Calendar,
  calendar: Calendar,
  call: Phone,
  camera: Camera,
  check: CheckCircle2,
  close: X,
  delete: Trash2,
  trash: Trash2,
  download: Download,
  edit: Edit3,
  event: Calendar,
  error: AlertTriangle,
  favorite: Heart,
  folder: Folder,
  help: HelpCircle,
  home: Home,
  info: Info,
  locationOn: MapPin,
  lock: Lock,
  lockOpen: Unlock,
  mail: Mail,
  menu: Menu,
  moreVert: MoreVertical,
  moreHoriz: MoreHorizontal,
  notificationsOff: BellOff,
  notifications: Bell,
  pause: Pause,
  payment: Wallet,
  person: User,
  phone: Phone,
  photo: ImageIcon,
  play: Play,
  print: Printer,
  refresh: RefreshCw,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shoppingCart: ShoppingCart,
  cart: ShoppingCart,
  star: Star,
  stop: Square,
  upload: Upload,
  visibility: Eye,
  visibilityOff: EyeOff,
  volumeMute: VolumeX,
  volumeOff: VolumeX,
  volumeUp: Volume2,
  warning: AlertTriangle,
  package: Package,
  inventory: Package,
  box: Package,
  receipt: Receipt,
  bill: Receipt,
  expense: Wallet,
  wallet: Wallet,
  trendingUp: TrendingUp,
  chart: TrendingUp,
  sales: TrendingUp,
  store: Store,
  sparkles: Sparkles,
  rupee: IndianRupee,
  currency: IndianRupee,
  clock: Clock,
  tag: Tag,
};

function resolveIconComponent(
  name: unknown
): React.ComponentType<{ size?: number; className?: string }> {
  const raw = typeof name === "string" ? name.trim() : "";
  if (!raw) return Info;
  return ICON_MAP[raw] || ICON_MAP[raw.toLowerCase()] || Info;
}

const BuzzCardApi = {
  name: CardApi.name,
  schema: CardApi.schema.extend({
    kicker: CommonSchemas.DynamicString.optional(),
    title: CommonSchemas.DynamicString.optional(),
    subtitle: CommonSchemas.DynamicString.optional(),
    icon: CommonSchemas.DynamicString.optional(),
    status: CommonSchemas.DynamicString.optional(),
    tone: z
      .enum(["indigo", "emerald", "blue", "amber", "rose"])
      .optional(),
  }),
};

const BuzzIconApi = {
  name: "Icon",
  schema: z.object({
    name: CommonSchemas.DynamicString,
    weight: z.number().optional(),
    accessibility: CommonSchemas.AccessibilityAttributes.optional(),
  }),
};

const BuzzButtonApi = {
  name: ButtonApi.name,
  schema: ButtonApi.schema.extend({
    tone: z
      .enum(["indigo", "emerald", "blue", "amber", "rose"])
      .optional(),
    fullWidth: z.boolean().optional(),
  }),
};

const BuzzChoicePickerApi = {
  name: ChoicePickerApi.name,
  schema: ChoicePickerApi.schema.extend({
    options: z.array(
      z.object({
        label: CommonSchemas.DynamicString,
        value: z.string(),
        hint: CommonSchemas.DynamicString.optional(),
      })
    ),
    customMode: z.enum(["text", "number", "currency", "units"]).optional(),
    customPlaceholder: CommonSchemas.DynamicString.optional(),
  }),
};

const BadgeApi = {
  name: "Badge",
  schema: z.object({
    text: CommonSchemas.DynamicString,
    tone: z
      .enum(["neutral", "indigo", "emerald", "blue", "amber", "rose"])
      .optional()
      .default("neutral"),
    weight: z.number().optional(),
  }),
};

const BuzzModalApi = {
  name: ModalApi.name,
  schema: ModalApi.schema.extend({
    title: CommonSchemas.DynamicString.optional(),
    size: z.enum(["sm", "md", "lg"]).optional(),
  }),
};

const MetricRowApi = {
  name: "MetricRow",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    value: CommonSchemas.DynamicString,
    previousValue: CommonSchemas.DynamicString.optional(),
    delta: CommonSchemas.DynamicString.optional(),
    tone: z
      .enum(["neutral", "indigo", "emerald", "blue", "amber", "rose"])
      .optional(),
    striped: z.boolean().optional(),
    weight: z.number().optional(),
  }),
};

const BuzzText = createComponentImplementation(TextApi, ({ props }) => {
  const content = String(props.text ?? "");
  const variant = props.variant ?? "body";
  const contentNode = renderInlineEmphasis(content);

  switch (variant) {
    case "h1":
      return (
        <h2 className="text-base sm:text-[17px] font-bold tracking-tight text-slate-900 dark:text-white leading-snug tabular-nums [overflow-wrap:anywhere]">
          {contentNode}
        </h2>
      );
    case "h2":
      return (
        <h3 className="text-[15px] sm:text-base font-bold tracking-tight text-slate-900 dark:text-white leading-snug tabular-nums [overflow-wrap:anywhere]">
          {contentNode}
        </h3>
      );
    case "h3":
      return (
        <h4 className="text-[14px] sm:text-[15px] font-semibold tracking-tight text-slate-900 dark:text-white leading-snug tabular-nums [overflow-wrap:anywhere]">
          {contentNode}
        </h4>
      );
    case "h4":
      return (
        <h5 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 leading-snug tabular-nums [overflow-wrap:anywhere]">
          {contentNode}
        </h5>
      );
    case "h5":
      return (
        <h6 className="text-[10px] font-semibold uppercase tracking-[0.09em] text-slate-400 dark:text-slate-500 leading-snug [overflow-wrap:anywhere]">
          {contentNode}
        </h6>
      );
    case "caption":
      return (
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 tabular-nums [overflow-wrap:anywhere]">
          {contentNode}
        </p>
      );
    default:
      return (
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300 tabular-nums [overflow-wrap:anywhere]">
          {contentNode}
        </p>
      );
  }
});

const BuzzBadge = createComponentImplementation(BadgeApi, ({ props }) => {
  const tone = typeof props.tone === "string" ? props.tone : "neutral";
  const toneClasses: Record<string, string> = {
    neutral: "text-slate-500 dark:text-slate-400",
    indigo: "text-indigo-600 dark:text-indigo-300",
    blue: "text-blue-600 dark:text-blue-300",
    emerald: "text-emerald-600 dark:text-emerald-400",
    amber: "text-amber-600 dark:text-amber-400",
    rose: "text-rose-600 dark:text-rose-400",
  };
  return (
    <span
      className={`inline-flex items-center text-[11px] font-semibold leading-tight tabular-nums max-w-full [overflow-wrap:anywhere] shrink-0 ${
        toneClasses[tone] || toneClasses.neutral
      }`}
    >
      {String(props.text ?? "")}
    </span>
  );
});

const BuzzMetricRow = createComponentImplementation(MetricRowApi, ({ props }) => {
  const deltaText = typeof props.delta === "string" ? props.delta.trim() : "";
  const isNegativeDelta = deltaText.startsWith("-");
  const hasPrevious =
    typeof props.previousValue === "string" && props.previousValue.trim().length > 0;
  const tone = typeof props.tone === "string" ? props.tone : "neutral";
  const striped = Boolean(props.striped);

  const valueToneClass: Record<string, string> = {
    neutral: "text-slate-900 dark:text-white",
    indigo: "text-indigo-600 dark:text-indigo-300",
    emerald: "text-emerald-600 dark:text-emerald-400",
    blue: "text-blue-600 dark:text-blue-400",
    amber: "text-amber-600 dark:text-amber-400",
    rose: "text-rose-600 dark:text-rose-400",
  };

  return (
    <div
      data-buzz-metric-tone={tone}
      className={`flex items-center justify-between gap-3 py-1.5 w-full min-w-0 ${
        striped
          ? "px-2 rounded-lg bg-slate-50/80 dark:bg-white/[0.03] my-0.5"
          : "border-b border-slate-100 dark:border-white/[0.07] last:border-b-0"
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-[12px] text-slate-500 dark:text-slate-400 [overflow-wrap:anywhere]">
          {String(props.label ?? "")}
        </span>
        {deltaText ? (
          <span
            className={`text-[11px] font-mono font-semibold tabular-nums shrink-0 ${
              isNegativeDelta
                ? "text-amber-600 dark:text-amber-400"
                : "text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {deltaText}
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5 font-mono tabular-nums justify-end shrink-0 max-w-[65%]">
        {hasPrevious ? (
          <>
            <span className="text-xs text-slate-400 dark:text-slate-500">
              {String(props.previousValue)}
            </span>
            <span className="text-slate-400 dark:text-slate-500 text-xs" aria-hidden="true">
              →
            </span>
          </>
        ) : null}
        <span
          className={`text-[12.5px] font-semibold [overflow-wrap:anywhere] ${
            valueToneClass[tone] || valueToneClass.neutral
          }`}
        >
          {String(props.value ?? "")}
        </span>
      </div>
    </div>
  );
});

const BuzzCard = createComponentImplementation(
  BuzzCardApi,
  ({ props, buildChild }) => {
    const kickerText =
      typeof props.kicker === "string" && props.kicker.trim()
        ? props.kicker.trim()
        : typeof props.status === "string" && props.status.trim()
          ? props.status.trim()
          : "";
    const tone = typeof props.tone === "string" ? props.tone : "";
    const IconComp =
      typeof props.icon === "string" && props.icon.trim()
        ? resolveIconComponent(props.icon)
        : null;
    const hasHeader = Boolean(props.title || props.subtitle || kickerText || IconComp);

    const cardBorderTone: Record<string, string> = {
      indigo: "border-slate-200/90 dark:border-white/[0.11]",
      emerald: "border-emerald-200/80 dark:border-emerald-500/20",
      blue: "border-slate-200/90 dark:border-white/[0.11]",
      amber: "border-amber-200/85 dark:border-amber-500/25",
      rose: "border-rose-200/85 dark:border-rose-500/25",
    };

    const kickerTone: Record<string, string> = {
      indigo: "text-indigo-600/85 dark:text-indigo-400/90",
      emerald: "text-emerald-600/85 dark:text-emerald-400/90",
      blue: "text-blue-600/85 dark:text-blue-400/90",
      amber: "text-amber-600/85 dark:text-amber-400/90",
      rose: "text-rose-600/85 dark:text-rose-400/90",
    };

    return (
      <div
        data-buzz-a2ui-card="true"
        data-buzz-card-tone={tone || "neutral"}
        className={`w-full min-w-0 max-w-full max-h-[540px] flex flex-col rounded-2xl bg-white dark:bg-[#0b0e17] border shadow-xs shadow-slate-900/[0.03] dark:shadow-black/30 p-3.5 overflow-hidden ${
          cardBorderTone[tone] || "border-slate-200/90 dark:border-white/[0.11]"
        }`}
      >
        {hasHeader ? (
          <div className="pb-2.5 mb-2.5 border-b border-slate-100 dark:border-white/[0.07] shrink-0 min-w-0">
            <div className="space-y-0.5 min-w-0">
              {kickerText || IconComp ? (
                <div className="flex items-center gap-1.5 min-w-0">
                  {IconComp ? (
                    <IconComp
                      size={12}
                      aria-hidden="true"
                      className={`shrink-0 ${
                        kickerTone[tone] || "text-slate-400 dark:text-slate-500"
                      }`}
                    />
                  ) : null}
                  {kickerText ? (
                    <p
                      className={`text-[10px] font-semibold uppercase tracking-[0.11em] leading-tight [overflow-wrap:anywhere] ${
                        kickerTone[tone] || "text-slate-400 dark:text-slate-500"
                      }`}
                    >
                      {kickerText}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {props.title ? (
                <h4 className="text-[14.5px] sm:text-[15px] font-semibold tracking-[-0.015em] text-slate-900 dark:text-white leading-snug [overflow-wrap:anywhere]">
                  {String(props.title)}
                </h4>
              ) : null}
              {props.subtitle ? (
                <p className="text-[12px] text-slate-500 dark:text-slate-400 leading-snug [overflow-wrap:anywhere]">
                  {String(props.subtitle)}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="w-full min-w-0 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
          {renderChildToken(props.child as unknown as ChildToken, buildChild)}
        </div>
      </div>
    );
  }
);

const BuzzColumn = createComponentImplementation(
  ColumnApi,
  ({ props, buildChild }) => {
    return (
      <div
        className={`flex flex-col gap-2.5 w-full min-w-0 max-w-full ${justifyToClass(
          props.justify
        )} ${alignToClass(props.align ?? "stretch")}`}
      >
        {renderChildList(props.children, buildChild)}
      </div>
    );
  }
);

const BuzzRow = createComponentImplementation(RowApi, ({ props, buildChild }) => {
  const needsFullWidth = Boolean(props.justify && props.justify !== "start");
  return (
    <div
      className={`flex flex-row flex-wrap gap-2 min-w-0 max-w-full ${
        needsFullWidth ? "w-full" : "w-auto"
      } ${justifyToClass(props.justify)} ${alignToClass(props.align ?? "center")}`}
    >
      {renderChildList(props.children, buildChild)}
    </div>
  );
});

const BuzzList = createComponentImplementation(ListApi, ({ props, buildChild }) => {
  const isHorizontal = props.direction === "horizontal";
  return (
    <div
      role="list"
      className={
        isHorizontal
          ? `flex flex-row gap-2 overflow-x-auto pb-1 min-w-0 max-w-full ${alignToClass(
              props.align ?? "stretch"
            )}`
          : `flex flex-col gap-1 w-full min-w-0 max-w-full ${alignToClass(
              props.align ?? "stretch"
            )}`
      }
    >
      {renderChildList(props.children, buildChild)}
    </div>
  );
});

const BuzzDivider = createComponentImplementation(DividerApi, ({ props }) => {
  if (props.axis === "vertical") {
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        className="w-px self-stretch bg-slate-200/80 dark:bg-white/[0.08] shrink-0 mx-0.5"
      />
    );
  }
  return (
    <hr className="w-full border-0 border-t border-slate-100 dark:border-white/[0.07] my-0.5" />
  );
});

const BuzzButton = createComponentImplementation(
  BuzzButtonApi,
  ({ props, buildChild, accessibilityRef }) => {
    const variant = props.variant ?? "default";
    const tone = typeof props.tone === "string" ? props.tone : "";
    const perfMode = isPerformanceModeEnabled();
    const isValid = props.isValid !== false;

    const primaryToneClasses: Record<string, string> = {
      indigo:
        "w-full bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white border-transparent font-semibold",
      emerald:
        "w-full bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white border-transparent font-semibold",
      blue:
        "w-full bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white border-transparent font-semibold",
      amber:
        "w-full bg-amber-500 hover:bg-amber-400 active:bg-amber-600 text-slate-950 border-transparent font-semibold",
      rose:
        "w-full bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white border-transparent font-semibold",
    };

    const defaultToneClasses: Record<string, string> = {
      indigo:
        "bg-indigo-50/70 hover:bg-indigo-100/80 dark:bg-indigo-500/[0.12] dark:hover:bg-indigo-500/[0.2] text-indigo-700 dark:text-indigo-200 border-indigo-200/90 dark:border-indigo-400/30 font-medium",
      emerald:
        "bg-emerald-50/70 hover:bg-emerald-100/80 dark:bg-emerald-500/[0.12] dark:hover:bg-emerald-500/[0.2] text-emerald-700 dark:text-emerald-200 border-emerald-200/90 dark:border-emerald-400/30 font-medium",
      blue:
        "bg-blue-50/70 hover:bg-blue-100/80 dark:bg-blue-500/[0.12] dark:hover:bg-blue-500/[0.2] text-blue-700 dark:text-blue-200 border-blue-200/90 dark:border-blue-400/30 font-medium",
      amber:
        "bg-amber-50/80 hover:bg-amber-100/80 dark:bg-amber-500/[0.12] dark:hover:bg-amber-500/[0.2] text-amber-800 dark:text-amber-200 border-amber-200/90 dark:border-amber-400/30 font-medium",
      rose:
        "bg-rose-50/70 hover:bg-rose-100/80 dark:bg-rose-500/[0.12] dark:hover:bg-rose-500/[0.2] text-rose-700 dark:text-rose-200 border-rose-200/90 dark:border-rose-400/30 font-medium",
    };

    const variantClass =
      variant === "primary"
        ? primaryToneClasses[tone] ||
          "w-full bg-slate-900 hover:bg-slate-800 active:bg-slate-950 dark:bg-white dark:hover:bg-slate-100 dark:active:bg-slate-200 text-white dark:text-slate-950 border-transparent font-semibold"
        : variant === "borderless"
          ? "bg-transparent hover:bg-slate-100 dark:hover:bg-white/[0.06] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border-transparent font-medium"
          : defaultToneClasses[tone] ||
            "bg-transparent hover:bg-slate-100 dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-200 border-slate-200/90 dark:border-white/[0.14] font-medium";

    const handleClick = () => {
      if (!isValid) return;
      if (typeof props.action === "function") {
        props.action();
      }
    };

    return (
      <button
        ref={accessibilityRef as React.Ref<HTMLButtonElement>}
        type="button"
        data-buzz-primary-confirm={variant === "primary" ? "true" : undefined}
        disabled={!isValid}
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-1.5 min-h-[42px] px-5 py-2.5 rounded-full border text-[13px] cursor-pointer select-none whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/60 dark:focus-visible:ring-white/40 disabled:opacity-45 disabled:cursor-not-allowed [&_p]:!text-inherit [&_p]:!font-inherit [&_p]:!leading-none ${
          props.fullWidth ? "w-full" : ""
        } ${perfMode ? "" : "transition-all active:scale-[0.985]"} ${variantClass}`}
      >
        {renderChildToken(props.child as unknown as ChildToken, buildChild)}
      </button>
    );
  }
);

const BuzzTextField = createComponentImplementation(
  TextFieldApi,
  ({ props, accessibilityRef, validationErrorsRef }) => {
    const fieldId = useId();
    const boundValue =
      props.value !== undefined && props.value !== null ? String(props.value) : "";
    const [localValue, setLocalValue] = useState(boundValue);

    useEffect(() => {
      setLocalValue(boundValue);
    }, [boundValue]);

    const currentValue = typeof props.setValue === "function" ? boundValue : localValue;
    const variant = props.variant ?? "shortText";
    const errors = Array.isArray(props.validationErrors) ? props.validationErrors : [];
    const hasError = errors.length > 0;

    const handleChange = (nextVal: string) => {
      setLocalValue(nextVal);
      if (typeof props.setValue === "function") {
        props.setValue(nextVal);
      }
    };

    const inputBaseClass = `w-full min-w-0 rounded-xl border px-3.5 py-2.5 text-[13px] bg-slate-50/80 dark:bg-white/[0.04] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-400/25 dark:focus:ring-white/20 transition-colors ${
      hasError
        ? "border-rose-400 dark:border-rose-500/70"
        : "border-slate-200/90 dark:border-white/[0.12] focus:border-slate-400 dark:focus:border-white/35"
    }`;

    return (
      <div className="flex flex-col gap-1.5 w-full min-w-0">
        {props.label ? (
          <label
            htmlFor={fieldId}
            className="text-xs font-medium text-slate-500 dark:text-slate-400 leading-tight"
          >
            {String(props.label)}
          </label>
        ) : null}

        {variant === "longText" ? (
          <textarea
            id={fieldId}
            ref={accessibilityRef as React.Ref<HTMLTextAreaElement>}
            rows={3}
            value={currentValue}
            onChange={(e) => handleChange(e.target.value)}
            className={`${inputBaseClass} resize-y min-h-[76px]`}
          />
        ) : (
          <input
            id={fieldId}
            ref={accessibilityRef as React.Ref<HTMLInputElement>}
            type={
              variant === "number"
                ? "number"
                : variant === "obscured"
                  ? "password"
                  : "text"
            }
            inputMode={variant === "number" ? "decimal" : undefined}
            value={currentValue}
            onChange={(e) => handleChange(e.target.value)}
            className={`${inputBaseClass} min-h-[42px] ${
              variant === "number" ? "font-mono tabular-nums" : ""
            }`}
          />
        )}

        {hasError ? (
          <p
            ref={validationErrorsRef as React.Ref<HTMLParagraphElement>}
            className="text-[11px] font-medium text-rose-600 dark:text-rose-400"
          >
            {errors[0]}
          </p>
        ) : null}
      </div>
    );
  }
);

const BuzzCheckBox = createComponentImplementation(
  CheckBoxApi,
  ({ props, accessibilityRef, validationErrorsRef }) => {
    const fieldId = useId();
    const boundChecked = Boolean(props.value);
    const [localChecked, setLocalChecked] = useState(boundChecked);

    useEffect(() => {
      setLocalChecked(boundChecked);
    }, [boundChecked]);

    const checked = typeof props.setValue === "function" ? boundChecked : localChecked;
    const errors = Array.isArray(props.validationErrors) ? props.validationErrors : [];

    const handleToggle = (next: boolean) => {
      setLocalChecked(next);
      if (typeof props.setValue === "function") {
        props.setValue(next);
      }
    };

    return (
      <div className="flex flex-col gap-1 w-full min-w-0">
        <label
          htmlFor={fieldId}
          className="flex items-center gap-3 min-h-[40px] px-2.5 py-2 -mx-2.5 rounded-xl cursor-pointer select-none transition-colors hover:bg-slate-100/80 dark:hover:bg-white/[0.04]"
        >
          <input
            id={fieldId}
            ref={accessibilityRef as React.Ref<HTMLInputElement>}
            type="checkbox"
            checked={checked}
            onChange={(e) => handleToggle(e.target.checked)}
            className="sr-only"
          />
          <span
            aria-hidden="true"
            className={`w-[18px] h-[18px] rounded-[5px] border-[1.5px] flex items-center justify-center shrink-0 transition-all ${
              checked
                ? "bg-slate-900 border-slate-900 text-white dark:bg-white dark:border-white dark:text-slate-950"
                : "border-slate-300 dark:border-slate-600 bg-transparent"
            }`}
          >
            {checked ? <Check size={12} strokeWidth={3} /> : null}
          </span>
          <span
            className={`text-[13.5px] leading-snug [overflow-wrap:anywhere] ${
              checked
                ? "font-medium text-slate-950 dark:text-white"
                : "text-slate-700 dark:text-slate-300"
            }`}
          >
            {String(props.label ?? "")}
          </span>
        </label>
        {errors.length > 0 ? (
          <p
            ref={validationErrorsRef as React.Ref<HTMLParagraphElement>}
            className="text-[11px] font-medium text-rose-600 dark:text-rose-400"
          >
            {errors[0]}
          </p>
        ) : null}
      </div>
    );
  }
);

function isCustomChoiceOption(opt: { value?: unknown; label?: unknown }): boolean {
  const val = String(opt?.value ?? "").trim().toLowerCase();
  const lbl = String(opt?.label ?? "").trim().toLowerCase();
  return val === "custom" || lbl === "custom" || lbl.startsWith("custom ");
}

function capChoiceOptions<T extends { value?: unknown; label?: unknown }>(
  opts: readonly T[],
  maxOptions: number = MAX_A2UI_CHOICE_OPTIONS
): T[] {
  if (opts.length <= maxOptions) return [...opts];
  const customIdx = opts.findIndex((o) => isCustomChoiceOption(o));
  if (customIdx >= maxOptions) {
    return [...opts.slice(0, maxOptions - 1), opts[customIdx]];
  }
  return opts.slice(0, maxOptions);
}

const BuzzChoicePicker = createComponentImplementation(
  BuzzChoicePickerApi,
  ({ props, accessibilityRef, validationErrorsRef }) => {
    const groupId = useId();
    const customInputId = useId();
    const customInputRef = React.useRef<HTMLInputElement | null>(null);
    const boundSelection = Array.isArray(props.value) ? props.value.map(String) : [];
    const [localSelection, setLocalSelection] = useState<string[]>(boundSelection);
    const [customText, setCustomText] = useState<string>(() => {
      const customEntry = boundSelection.find((s) =>
        s.toLowerCase().startsWith("custom:")
      );
      return customEntry ? customEntry.slice(7) : "";
    });
    const [query, setQuery] = useState("");

    useEffect(() => {
      setLocalSelection(boundSelection);
      const customEntry = boundSelection.find((s) =>
        s.toLowerCase().startsWith("custom:")
      );
      if (customEntry) {
        setCustomText(customEntry.slice(7));
      }
    }, [JSON.stringify(boundSelection)]);

    const selected =
      typeof props.setValue === "function" ? boundSelection : localSelection;
    const isSingle = props.variant === "mutuallyExclusive";
    const isChips = props.displayStyle === "chips";
    const rawOptions = (Array.isArray(props.options) ? props.options : []) as Array<{
      label?: unknown;
      value: string;
      hint?: unknown;
    }>;
    const cappedOptions = useMemo(
      () => capChoiceOptions(rawOptions, MAX_A2UI_CHOICE_OPTIONS),
      [rawOptions]
    );
    const isSearchable = Boolean(props.filterable) || cappedOptions.length > 6;
    const errors = Array.isArray(props.validationErrors) ? props.validationErrors : [];

    const customOption = useMemo(
      () => cappedOptions.find((opt) => isCustomChoiceOption(opt)),
      [cappedOptions]
    );

    const isCustomSelected = useMemo(() => {
      if (!customOption) return false;
      return selected.some((s) => {
        const lower = s.trim().toLowerCase();
        return (
          s === customOption.value ||
          lower === "custom" ||
          lower.startsWith("custom:")
        );
      });
    }, [customOption, selected]);

    const resolvedCustomMode = useMemo<"text" | "number" | "currency" | "units">(() => {
      if (
        props.customMode === "currency" ||
        props.customMode === "units" ||
        props.customMode === "number" ||
        props.customMode === "text"
      ) {
        return props.customMode;
      }
      const labelStr = String(props.label ?? "").toLowerCase();
      const nonCustomLabels = cappedOptions
        .filter((opt) => !isCustomChoiceOption(opt))
        .map((opt) => String(opt.label ?? opt.value ?? ""));
      if (
        /(price|rate|mrp|amount|rs|₹)/i.test(labelStr) ||
        nonCustomLabels.some((s) => /₹|\brs\.?/i.test(s))
      ) {
        return "currency";
      }
      if (
        /(stock|qty|quantity|units?|pcs)/i.test(labelStr) ||
        nonCustomLabels.some((s) => /\bunits?\b|^\+\d+$/i.test(s))
      ) {
        return "units";
      }
      if (nonCustomLabels.length > 0 && nonCustomLabels.every((s) => /^[+-]?\d+(?:\.\d+)?$/.test(s.trim()))) {
        return "number";
      }
      return "text";
    }, [props.customMode, props.label, cappedOptions]);

    const isNumericInput = resolvedCustomMode !== "text";

    const resolvedPlaceholder = useMemo(() => {
      if (typeof props.customPlaceholder === "string" && props.customPlaceholder.trim()) {
        return props.customPlaceholder.trim();
      }
      if (resolvedCustomMode === "currency") return "Enter price...";
      if (resolvedCustomMode === "units") return "Enter quantity...";
      if (resolvedCustomMode === "number") return "Enter custom value...";
      return "Type your own choice...";
    }, [props.customPlaceholder, resolvedCustomMode]);

    const filteredOptions = useMemo(() => {
      if (!isSearchable || !query.trim()) return cappedOptions;
      const q = query.trim().toLowerCase();
      return cappedOptions.filter(
        (opt) =>
          String(opt.label ?? opt.value).toLowerCase().includes(q) ||
          String(opt.hint ?? "").toLowerCase().includes(q)
      );
    }, [cappedOptions, isSearchable, query]);

    const commitSelection = (next: string[]) => {
      setLocalSelection(next);
      if (typeof props.setValue === "function") {
        props.setValue(next);
      }
    };

    const formatCustomToken = (raw: string): string => {
      const trimmed = raw.trim();
      return trimmed ? `custom:${trimmed}` : "custom";
    };

    const toggleOption = (opt: { value: string; label?: unknown }) => {
      const val = opt.value;
      const isCustom = isCustomChoiceOption(opt);

      if (isSingle) {
        if (isCustom) {
          commitSelection([formatCustomToken(customText)]);
          window.setTimeout(() => customInputRef.current?.focus(), 0);
        } else {
          commitSelection([val]);
        }
        return;
      }

      if (isCustom) {
        if (isCustomSelected) {
          commitSelection(
            selected.filter((item) => {
              const lower = item.trim().toLowerCase();
              return item !== val && lower !== "custom" && !lower.startsWith("custom:");
            })
          );
        } else {
          commitSelection([...selected, formatCustomToken(customText)]);
          window.setTimeout(() => customInputRef.current?.focus(), 0);
        }
        return;
      }

      if (selected.includes(val)) {
        commitSelection(selected.filter((item) => item !== val));
      } else {
        commitSelection([...selected, val]);
      }
    };

    const handleCustomInputChange = (nextVal: string) => {
      setCustomText(nextVal);
      const token = formatCustomToken(nextVal);
      if (isSingle) {
        commitSelection([token]);
      } else {
        const withoutCustom = selected.filter((item) => {
          const lower = item.trim().toLowerCase();
          return (
            item !== customOption?.value &&
            lower !== "custom" &&
            !lower.startsWith("custom:")
          );
        });
        commitSelection([...withoutCustom, token]);
      }
    };

    const handleCustomKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const cardEl = e.currentTarget.closest('[data-buzz-a2ui-card="true"]');
      const confirmBtn = cardEl?.querySelector<HTMLButtonElement>(
        'button[data-buzz-primary-confirm="true"]'
      );
      if (confirmBtn && !confirmBtn.disabled) {
        confirmBtn.click();
      }
    };

    return (
      <fieldset
        ref={accessibilityRef as React.Ref<HTMLFieldSetElement>}
        className="flex flex-col gap-1.5 w-full min-w-0 border-0 p-0 m-0"
      >
        {props.label ? (
          <legend className="text-[13px] font-normal text-slate-500 dark:text-slate-400 mb-1 leading-snug">
            {String(props.label)}
          </legend>
        ) : null}

        {isSearchable ? (
          <div className="relative flex items-center w-full mb-1">
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 text-slate-400 dark:text-slate-500"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${cappedOptions.length} options...`}
              aria-label={props.label ? `Filter ${String(props.label)}` : "Filter options"}
              className="w-full min-h-[38px] rounded-xl border border-slate-200/90 dark:border-white/[0.12] bg-slate-50/80 dark:bg-white/[0.04] pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-400/60"
            />
          </div>
        ) : null}

        {filteredOptions.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 px-2 py-3 text-center">
            No options match "{query.trim()}".
          </p>
        ) : isChips ? (
          <div
            className={`flex flex-wrap gap-2 w-full py-0.5 ${
              cappedOptions.length > 8 ? "max-h-[220px] overflow-y-auto pr-0.5" : ""
            }`}
          >
            {filteredOptions.map((opt) => {
              const isCustom = isCustomChoiceOption(opt);
              const isSelected = isCustom ? isCustomSelected : selected.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => toggleOption(opt)}
                  className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-full border text-xs cursor-pointer transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/50 dark:focus-visible:ring-white/40 ${
                    isSelected
                      ? "bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-950 dark:border-white font-semibold"
                      : "bg-transparent hover:bg-slate-100/90 dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-300 border-slate-200/90 dark:border-white/[0.14] font-medium"
                  }`}
                >
                  <span className="[overflow-wrap:anywhere]">{String(opt.label)}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div
            className={`flex flex-col gap-0.5 w-full ${
              cappedOptions.length > 4
                ? "max-h-[176px] overflow-y-auto overscroll-contain py-1 border-y border-slate-100 dark:border-white/[0.06] pr-0.5"
                : ""
            }`}
          >
            {filteredOptions.map((opt, idx) => {
              const isCustom = isCustomChoiceOption(opt);
              const isSelected = isCustom ? isCustomSelected : selected.includes(opt.value);
              const optId = `${groupId}_opt_${idx}`;
              const hintText =
                typeof opt.hint === "string" && opt.hint.trim() ? opt.hint.trim() : "";
              return (
                <label
                  key={opt.value}
                  htmlFor={optId}
                  className={`flex items-center gap-2.5 min-h-[40px] px-2.5 py-1.5 rounded-xl cursor-pointer transition-all select-none ${
                    isSelected
                      ? "bg-slate-100/90 dark:bg-white/[0.075] ring-1 ring-slate-900/[0.08] dark:ring-white/[0.12]"
                      : "bg-transparent hover:bg-slate-100/60 dark:hover:bg-white/[0.04]"
                  }`}
                >
                  <input
                    id={optId}
                    type={isSingle ? "radio" : "checkbox"}
                    name={isSingle ? groupId : undefined}
                    checked={isSelected}
                    onChange={() => toggleOption(opt)}
                    className="sr-only"
                  />
                  {isSingle ? (
                    <span
                      aria-hidden="true"
                      className={`w-[18px] h-[18px] rounded-full border-[1.5px] flex items-center justify-center shrink-0 transition-all ${
                        isSelected
                          ? "bg-slate-900 border-slate-900 dark:bg-white dark:border-white"
                          : "border-slate-300 dark:border-slate-600 bg-transparent"
                      }`}
                    >
                      {isSelected ? (
                        <span className="w-[7px] h-[7px] rounded-full bg-white dark:bg-[#0b0e17]" />
                      ) : null}
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`w-[18px] h-[18px] rounded-[5px] border-[1.5px] flex items-center justify-center shrink-0 transition-all ${
                        isSelected
                          ? "bg-slate-900 border-slate-900 text-white dark:bg-white dark:border-white dark:text-slate-950"
                          : "border-slate-300 dark:border-slate-600 bg-transparent"
                      }`}
                    >
                      {isSelected ? <Check size={12} strokeWidth={3} /> : null}
                    </span>
                  )}
                  <span
                    className={`text-[13.5px] leading-snug [overflow-wrap:anywhere] min-w-0 ${
                      isSelected
                        ? "font-medium text-slate-950 dark:text-white"
                        : "text-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {String(opt.label)}
                  </span>
                  {hintText ? (
                    <span className="ml-auto pl-2 text-[11.5px] font-normal text-slate-400 dark:text-slate-500 truncate max-w-[44%] text-right tabular-nums">
                      {hintText}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        )}

        {customOption && isCustomSelected ? (
          <div className="pt-1 w-full min-w-0">
            <label htmlFor={customInputId} className="sr-only">
              {resolvedCustomMode === "currency"
                ? "Custom price"
                : resolvedCustomMode === "units"
                  ? "Custom quantity"
                  : "Custom value"}
            </label>
            <div className="relative flex items-center w-full min-w-0">
              {resolvedCustomMode === "currency" ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3.5 text-[13px] font-mono font-medium text-slate-400 dark:text-slate-500"
                >
                  ₹
                </span>
              ) : null}
              <input
                id={customInputId}
                ref={customInputRef}
                type={isNumericInput ? "number" : "text"}
                inputMode={
                  resolvedCustomMode === "units"
                    ? "numeric"
                    : isNumericInput
                      ? "decimal"
                      : "text"
                }
                min={isNumericInput ? 1 : undefined}
                max={isNumericInput ? 10000 : undefined}
                value={customText}
                onChange={(e) => handleCustomInputChange(e.target.value)}
                onKeyDown={handleCustomKeyDown}
                placeholder={resolvedPlaceholder}
                aria-label={
                  resolvedCustomMode === "currency"
                    ? "Custom price"
                    : resolvedCustomMode === "units"
                      ? "Custom quantity"
                      : "Custom value"
                }
                className={`w-full min-w-0 min-h-[42px] rounded-xl border border-slate-200/90 dark:border-white/[0.15] bg-slate-50/80 dark:bg-white/[0.04] py-2 text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-400 dark:focus:border-white/40 transition-colors [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${
                  resolvedCustomMode === "currency"
                    ? "pl-8 pr-3.5 font-mono tabular-nums"
                    : resolvedCustomMode === "units"
                      ? "pl-3.5 pr-14 font-mono tabular-nums"
                      : isNumericInput
                        ? "px-3.5 font-mono tabular-nums"
                        : "px-3.5"
                }`}
              />
              {resolvedCustomMode === "units" ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-3.5 text-[11.5px] font-medium text-slate-400 dark:text-slate-500"
                >
                  units
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {errors.length > 0 ? (
          <p
            ref={validationErrorsRef as React.Ref<HTMLParagraphElement>}
            className="text-[11px] font-medium text-rose-600 dark:text-rose-400"
          >
            {errors[0]}
          </p>
        ) : null}
      </fieldset>
    );
  }
);

const BuzzSlider = createComponentImplementation(
  SliderApi,
  ({ props, accessibilityRef, validationErrorsRef }) => {
    const fieldId = useId();
    const min = typeof props.min === "number" ? props.min : 0;
    const max = typeof props.max === "number" ? props.max : 100;
    const boundVal =
      typeof props.value === "number" && Number.isFinite(props.value) ? props.value : min;
    const [localVal, setLocalVal] = useState(boundVal);

    useEffect(() => {
      setLocalVal(boundVal);
    }, [boundVal]);

    const currentVal = typeof props.setValue === "function" ? boundVal : localVal;
    const errors = Array.isArray(props.validationErrors) ? props.validationErrors : [];

    const handleChange = (next: number) => {
      setLocalVal(next);
      if (typeof props.setValue === "function") {
        props.setValue(next);
      }
    };

    return (
      <div className="flex flex-col gap-1.5 w-full min-w-0 py-0.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={fieldId}
            className="text-xs font-medium text-slate-500 dark:text-slate-400"
          >
            {props.label ? String(props.label) : "Value"}
          </label>
          <span className="text-[13px] font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
            {currentVal}
          </span>
        </div>
        <input
          id={fieldId}
          ref={accessibilityRef as React.Ref<HTMLInputElement>}
          type="range"
          min={min}
          max={max}
          value={currentVal}
          onChange={(e) => handleChange(Number(e.target.value))}
          className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-slate-200 dark:bg-white/15 accent-slate-900 dark:accent-white"
        />
        <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
          <span>{min}</span>
          <span>{max}</span>
        </div>
        {errors.length > 0 ? (
          <p
            ref={validationErrorsRef as React.Ref<HTMLParagraphElement>}
            className="text-[11px] font-medium text-rose-600 dark:text-rose-400"
          >
            {errors[0]}
          </p>
        ) : null}
      </div>
    );
  }
);

const BuzzDateTimeInput = createComponentImplementation(
  DateTimeInputApi,
  ({ props, accessibilityRef, validationErrorsRef }) => {
    const fieldId = useId();
    const boundVal = typeof props.value === "string" ? props.value : "";
    const [localVal, setLocalVal] = useState(boundVal);

    useEffect(() => {
      setLocalVal(boundVal);
    }, [boundVal]);

    const currentVal = typeof props.setValue === "function" ? boundVal : localVal;
    const enableDate = props.enableDate !== false;
    const enableTime = Boolean(props.enableTime);
    const inputType =
      enableDate && enableTime
        ? "datetime-local"
        : enableTime
          ? "time"
          : "date";
    const errors = Array.isArray(props.validationErrors) ? props.validationErrors : [];

    const handleChange = (next: string) => {
      setLocalVal(next);
      if (typeof props.setValue === "function") {
        props.setValue(next);
      }
    };

    return (
      <div className="flex flex-col gap-1.5 w-full min-w-0">
        {props.label ? (
          <label
            htmlFor={fieldId}
            className="text-xs font-medium text-slate-500 dark:text-slate-400"
          >
            {String(props.label)}
          </label>
        ) : null}
        <input
          id={fieldId}
          ref={accessibilityRef as React.Ref<HTMLInputElement>}
          type={inputType}
          value={currentVal}
          min={typeof props.min === "string" ? props.min : undefined}
          max={typeof props.max === "string" ? props.max : undefined}
          onChange={(e) => handleChange(e.target.value)}
          className="w-full min-h-[42px] rounded-xl border border-slate-200/90 dark:border-white/[0.12] bg-slate-50/80 dark:bg-white/[0.04] px-3.5 py-2 text-[13px] font-mono text-slate-900 dark:text-white tabular-nums [color-scheme:light] dark:[color-scheme:dark] focus:outline-none focus:border-slate-400 dark:focus:border-white/35"
        />
        {errors.length > 0 ? (
          <p
            ref={validationErrorsRef as React.Ref<HTMLParagraphElement>}
            className="text-[11px] font-medium text-rose-600 dark:text-rose-400"
          >
            {errors[0]}
          </p>
        ) : null}
      </div>
    );
  }
);

const BuzzTabs = createComponentImplementation(TabsApi, ({ props, buildChild }) => {
  const tabs = Array.isArray(props.tabs) ? props.tabs : [];
  const [activeIndex, setActiveIndex] = useState(0);
  const safeIndex = Math.min(activeIndex, Math.max(0, tabs.length - 1));
  const activeTab = tabs[safeIndex];

  if (tabs.length === 0) return null;

  return (
    <div className="flex flex-col gap-3 w-full min-w-0">
      <div
        role="tablist"
        className="flex flex-row gap-1 p-1 rounded-full bg-slate-100 dark:bg-white/[0.06] overflow-x-auto"
      >
        {tabs.map((tab, idx) => {
          const isActive = idx === safeIndex;
          return (
            <button
              key={`${String(tab.title)}_${idx}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveIndex(idx)}
              className={`flex-1 min-w-fit min-h-[32px] px-3.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-all whitespace-nowrap ${
                isActive
                  ? "bg-white dark:bg-white/15 text-slate-900 dark:text-white shadow-xs"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              {String(tab.title ?? `Tab ${idx + 1}`)}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" className="w-full min-w-0">
        {activeTab
          ? renderChildToken(activeTab.child as unknown as ChildToken, buildChild)
          : null}
      </div>
    </div>
  );
});

const BuzzModal = createComponentImplementation(BuzzModalApi, ({ props, buildChild }) => {
  const [open, setOpen] = useState(false);
  const modalTitle =
    typeof props.title === "string" && props.title.trim()
      ? props.title.trim()
      : "Details";
  const modalWidthClass =
    props.size === "sm"
      ? "max-w-sm"
      : props.size === "lg"
        ? "max-w-xl"
        : "max-w-md";

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const modalPortal =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={modalTitle}
            className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center p-3 sm:p-5 bg-black/60 backdrop-blur-[2px]"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div
              className={`relative w-full ${modalWidthClass} max-h-[84dvh] flex flex-col rounded-2xl bg-white dark:bg-[#0c0f18] border border-slate-200/90 dark:border-white/[0.11] shadow-2xl overflow-hidden`}
            >
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-100 dark:border-white/[0.08] shrink-0">
                <span className="text-[13px] font-semibold tracking-tight text-slate-900 dark:text-white truncate">
                  {modalTitle}
                </span>
                <button
                  type="button"
                  aria-label="Close dialog"
                  onClick={() => setOpen(false)}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-full text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain flex-1 min-h-0">
                {renderChildToken(props.content as unknown as ChildToken, buildChild)}
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div className="flex w-full min-w-0 max-w-full">
      <div
        onClickCapture={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        className="flex w-full min-w-0 max-w-full"
      >
        {renderChildToken(props.trigger as unknown as ChildToken, buildChild)}
      </div>
      {modalPortal}
    </div>
  );
});

const BuzzIcon = createComponentImplementation(BuzzIconApi, ({ props }) => {
  const IconComp = resolveIconComponent(props.name);
  return (
    <span
      aria-hidden="true"
      className="inline-flex items-center justify-center text-slate-500 dark:text-slate-400 shrink-0"
    >
      <IconComp size={15} />
    </span>
  );
});

const BuzzImage = createComponentImplementation(ImageApi, ({ props }) => {
  const [failed, setFailed] = useState(false);
  const url = typeof props.url === "string" ? props.url.trim() : "";
  const isSafeUrl =
    url.startsWith("https://") ||
    url.startsWith("http://") ||
    url.startsWith("/") ||
    url.startsWith("data:image/");

  const variantClasses: Record<string, string> = {
    icon: "w-8 h-8 rounded-lg",
    avatar: "w-10 h-10 rounded-full",
    smallFeature: "w-16 h-16 rounded-xl",
    mediumFeature: "w-full max-h-44 rounded-xl",
    largeFeature: "w-full max-h-60 rounded-xl",
    header: "w-full h-32 rounded-xl",
  };
  const fitClasses: Record<string, string> = {
    contain: "object-contain",
    cover: "object-cover",
    fill: "object-fill",
    none: "object-none",
    scaleDown: "object-scale-down",
  };

  const sizeCls =
    variantClasses[props.variant ?? "mediumFeature"] || variantClasses.mediumFeature;
  const fitCls = fitClasses[props.fit ?? "cover"] || fitClasses.cover;

  if (!isSafeUrl || failed) {
    return (
      <div
        className={`${sizeCls} bg-slate-100 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] flex items-center justify-center text-slate-400 dark:text-slate-500`}
        aria-label={String(props.description ?? "Image placeholder")}
      >
        <ImageIcon size={18} />
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={String(props.description ?? "")}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeCls} ${fitCls} border border-slate-200/80 dark:border-white/[0.08] bg-slate-100 dark:bg-slate-900`}
    />
  );
});

const {
  BuzzGrid,
  BuzzKpiCard,
  BuzzProgressBar,
  BuzzAlert,
  BuzzAccordion,
  BuzzTable,
} = createBuzzRichComponents(resolveIconComponent);

export const BUZZ_A2UI_COMPONENTS: ReactCatalogComponent[] = [
  BuzzText,
  BuzzBadge,
  BuzzMetricRow,
  BuzzCard,
  BuzzColumn,
  BuzzRow,
  BuzzGrid,
  BuzzKpiCard,
  BuzzProgressBar,
  BuzzAlert,
  BuzzAccordion,
  BuzzTable,
  BuzzChart,
  BuzzList,
  BuzzDivider,
  BuzzButton,
  BuzzTextField,
  BuzzCheckBox,
  BuzzChoicePicker,
  BuzzSlider,
  BuzzDateTimeInput,
  BuzzTabs,
  BuzzModal,
  BuzzIcon,
  BuzzImage,
];

export const buzzA2uiCatalog = new Catalog<ReactCatalogComponent>(
  BUZZ_A2UI_CATALOG_ID,
  BUZZ_A2UI_COMPONENTS,
  V09_SPEC_FUNCTIONS
);
