import React, { useState, useEffect, useRef, Fragment } from "react";
import axios from "axios";
import { Send, Copy, Check, X, AlertTriangle, Mic, Download, Square, Menu } from "lucide-react";
import ChatThreadSidebar from "./ChatThreadSidebar.jsx";
import { useStore } from "../store/useStore.js";

// Web Speech API - only Chrome/Edge/Safari ship this, and only under the
// vendor-prefixed name, so neither exists in Firefox at all. Resolved once
// at module load; the mic button below hides itself entirely when both are
// undefined rather than rendering something that can never work.
const SpeechRecognitionCtor =
  (typeof window !== "undefined" &&
    (window.SpeechRecognition || window.webkitSpeechRecognition)) ||
  null;

const pushChatAlert = (msg) => useStore.getState().pushAlert(msg);

// Same dynamic dev-mode fallback as useStore.js - see there for rationale.
const BASE_URL = (
  import.meta.env.VITE_TM_BACKEND_URL ||
  (import.meta.env.DEV
    ? `http://${window.location.hostname}:5000`
    : "https://api.stalk-my-money.in/")
).replace(/\/?$/, "");
const CHAT_URL = `${BASE_URL}/user/chat`;
const THREADS_URL = `${CHAT_URL}/threads`;

/** Only show buffering UI after this delay so fast replies do not flicker. */
const BUFFERING_SHOW_MS = 380;

let messageIdCounter = 0;
const nextMessageId = () => `m${++messageIdCounter}`;

const newThreadId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `t${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Starting points. `send: false` only fills the box, so nothing is changed by one tap. */
const SUGGESTIONS = [
  { icon: "💸", title: "Add an expense", hint: "Fill in amount and bank", text: "Add an expense of ₹", send: false },
  { icon: "🏦", title: "Check balances", hint: "All your banks", text: "Show my bank balances", send: true },
  { icon: "🏷️", title: "Show tags", hint: "Create, rename, delete", text: "Show my tags", send: true },
  { icon: "📄", title: "Get a report", hint: "PDF or CSV", text: "Download this month's expenses as PDF", send: true },
];

/** Turns a saved chat from the server into the dialog's message shape. */
const toDialogMessages = ({ messages, pending_confirmation }) =>
  messages.map((message, index) => ({
    id: nextMessageId(),
    role: message.role,
    text: message.content,
    ts: new Date(message.created_at).getTime(),
    agents: message.agents,
    // Only the newest reply can still be waiting for Confirm/Cancel.
    pendingConfirmation:
      pending_confirmation && index === messages.length - 1 && message.role === "assistant",
  }));

const formatMessageTime = (ts) =>
  new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The backend's own error/guardrail-refusal replies all start this way
 * (see ChatService._run/_validate_and_prepare) - used to style them as a
 * distinct "this didn't work" state rather than a normal answer. */
const isErrorReply = (text) => /^sorry[,.]/i.test((text || "").trim());

function extractChatReply(data) {
  if (data == null) return "";
  if (typeof data === "string") return data;
  const v =
    data.answer ??
    data.reply ??
    data.response ??
    data.message ??
    (typeof data.data === "string"
      ? data.data
      : (data.data?.answer ?? data.data?.reply ?? data.data?.message));
  if (typeof v === "string") return v;
  if (v != null && typeof v === "object") return JSON.stringify(v);
  try {
    return JSON.stringify(data);
  } catch {
    return "No reply";
  }
}

/**
 * Renders a markdown-like text string into React elements.
 * Supports:
 *   - **bold** → <strong>
 *   - bullet lines starting with "- " → <ul><li> list
 *   - newlines → line breaks (or list grouping)
 */
function renderMarkdown(text) {
  if (!text) return null;

  const lines = text.split("\n");
  const elements = [];
  let listItems = [];
  let keyCounter = 0;

  const flushList = () => {
    if (listItems.length > 0) {
      elements.push(
        <ul
          key={`ul-${keyCounter++}`}
          style={{ margin: "4px 0 4px 16px", padding: 0 }}
        >
          {listItems}
        </ul>,
      );
      listItems = [];
    }
  };

  const parseBold = (str, baseKey) => {
    // First, normalize **text** markers and currency+amount patterns into a
    // single token stream using a combined regex.
    // Group 1: **bold**  |  Group 2: currency symbol + optional space + optional sign + number
    const tokenRegex =
      /\*\*(.+?)\*\*|([\u20B9$€£¥₩₺₴₦₨\u00A3\u00A5]+\s*[-\u2011\u2012\u2013\u2014+]?\s*[\d,]+(?:\.\d+)?)/g;
    const result = [];
    let last = 0;
    let match;
    let idx = 0;
    while ((match = tokenRegex.exec(str)) !== null) {
      if (match.index > last) {
        result.push(str.slice(last, match.index));
      }
      const content = match[1] ?? match[2];
      result.push(<strong key={`${baseKey}-b${idx++}`}>{content}</strong>);
      last = match.index + match[0].length;
    }
    if (last < str.length) {
      result.push(str.slice(last));
    }
    return result;
  };

  let tableRows = [];
  // The |---|:--| row under a table header. Models sometimes use unicode dashes.
  const isDivider = (cells) => cells.every((c) => /^[\s:\-\u2010-\u2015]*$/.test(c));

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const [head, ...body] = tableRows.filter((cells) => !isDivider(cells));
    tableRows = [];
    if (!head) return;
    const key = keyCounter++;
    const renderRow = (cells, Cell, rowKey) => (
      <tr key={rowKey}>
        {cells.map((cell, i) => (
          <Cell key={i}>{parseBold(cell, `${rowKey}-${i}`)}</Cell>
        ))}
      </tr>
    );
    elements.push(
      <div className="chat-table-wrap" key={`table-${key}`}>
        <table className="chat-table">
          <thead>{renderRow(head, "th", `th-${key}`)}</thead>
          <tbody>{body.map((cells, i) => renderRow(cells, "td", `td-${key}-${i}`))}</tbody>
        </table>
      </div>,
    );
  };

  lines.forEach((line, lineIdx) => {
    const trimmed = line.trimStart();
    const row = line.trim();
    if (row.length > 1 && row.startsWith("|") && row.endsWith("|")) {
      flushList();
      tableRows.push(row.slice(1, -1).split("|").map((c) => c.trim()));
      return;
    }
    flushTable();
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      const content = trimmed.slice(2);
      listItems.push(
        <li key={`li-${keyCounter++}`}>
          {parseBold(content, `li-${lineIdx}`)}
        </li>,
      );
    } else {
      flushList();
      if (line === "") {
        elements.push(<br key={`br-${keyCounter++}`} />);
      } else {
        elements.push(
          <span key={`line-${keyCounter++}`}>
            {parseBold(line, `line-${lineIdx}`)}
            {"\n"}
          </span>,
        );
      }
    }
  });

  flushList();
  flushTable();
  return elements;
}

/** Both resolve to {answer, pendingConfirmation, risk, download} - the
 * agent backend may pause a write action (add/delete expense, create
 * tag) for the user's explicit approval instead of answering
 * immediately; see app/services/agent/ on the backend. `risk` is Jev's
 * (TypeSafe AI) advisory read on how unusual/risky a pending proposal
 * looks - null whenever that's unconfigured or unsure, never required.
 * `download` is set only when this turn called export_expenses - a
 * base64-encoded file (see ChatDownload in app/schemas/chat.py) small
 * enough to travel inline in this same response rather than needing a
 * separate download endpoint. */
/** POSTs to the streaming chat endpoint, which sends one JSON object per
 * line: an "agent" line each time an agent starts, then one "result" line.
 * onAgent is called as the agent lines arrive; the result is returned. */
async function postChatStream(body, signal, onAgent) {
  let handledLines = 0;
  const readLines = (text) => {
    // The last piece is either empty or a line that is still arriving.
    const lines = text.split("\n").slice(0, -1);
    const events = lines.slice(handledLines).map((line) => JSON.parse(line));
    handledLines = lines.length;
    return events;
  };

  const r = await axios.post(`${CHAT_URL}/stream`, body, {
    signal,
    responseType: "text",
    onDownloadProgress: (progress) => {
      const xhr = progress.event?.target;
      if (xhr?.status !== 200) return; // an error body is not a stream
      readLines(xhr.responseText).forEach((event) => {
        if (event.type === "agent") onAgent(event.name);
      });
    },
  });

  const lastLine = r.data.trim().split("\n").pop();
  const data = JSON.parse(lastLine);
  return {
    answer: extractChatReply(data),
    pendingConfirmation: !!data.pending_confirmation,
    risk: data.risk ?? null,
    agents: data.agents ?? [],
    download: data.download ?? null,
  };
}

const postChatQuestion = (threadId, question, signal, onAgent) =>
  postChatStream({ thread_id: threadId, question }, signal, onAgent);

const postChatConfirm = (threadId, approve, signal, onAgent) =>
  postChatStream({ thread_id: threadId, confirm: approve }, signal, onAgent);

/** True for the error axios throws when a request is aborted via
 * AbortController (see stopGenerating below) - distinct from a real
 * network/server failure, so the catch blocks can skip showing an error
 * bubble for a cancellation the user asked for themselves. */
const isAbortError = (err) =>
  axios.isCancel(err) || err?.code === "ERR_CANCELED" || err?.name === "CanceledError";

/** Decodes a base64 ChatDownload payload and triggers a normal browser
 * file-save - no server round-trip, the bytes are already here. */
function triggerDownload({ filename, mime_type, content_b64 }) {
  try {
    const byteChars = atob(content_b64);
    const bytes = new Uint8Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime_type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    pushChatAlert("Couldn't prepare that file for download.");
  }
}

const isMobileViewport = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(max-width: 860px)").matches;

// Explicit, self-owned {left, top, width, height} in px - computed once per
// open, then only ever changed by drag/resize math below. Deliberately NOT
// relying on the overlay's flex-centering for position: a flex-centered box
// recenters itself whenever its width/height changes, which was silently
// moving the *opposite* edge during a resize (shrink from the west edge and
// the east edge drifted too, since the browser kept re-centering the box).
// A fully explicit rect sidesteps that entirely.
const computeDefaultRect = () => {
  if (isMobileViewport()) {
    // Tablets get a large centered window; phones are made full screen in CSS.
    // Dragging and resizing are disabled here (see isMobileViewport()).
    const width = Math.min(window.innerWidth - 32, 720);
    const height = Math.round(window.innerHeight * 0.85);
    return {
      left: (window.innerWidth - width) / 2,
      top: (window.innerHeight - height) / 2,
      width,
      height,
    };
  }
  const width = Math.min(860, window.innerWidth * 0.95);
  const height = Math.min(720, window.innerHeight * 0.95);
  return {
    left: (window.innerWidth - width) / 2,
    top: (window.innerHeight - height) / 2,
    width,
    height,
  };
};

export default function ChatAssistantDialog({ open, onClose }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [bufferingVisible, setBufferingVisible] = useState(false);
  // True while a confirmed action's DB write has replied but the
  // dashboard (banks/expenses/tags) is still being re-pulled in the
  // background - shows a small "Updating dashboard…" indicator so it's
  // clear the UI hasn't caught up yet, without blocking the chat input.
  const [syncingDashboard, setSyncingDashboard] = useState(false);
  // Agents that have started for the request in flight, in order.
  const [liveAgents, setLiveAgents] = useState([]);
  const [threads, setThreads] = useState([]);
  const [threadsFailed, setThreadsFailed] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState(null);
  const [threadStatus, setThreadStatus] = useState("ready"); // ready | loading | error
  const [sidebarOpen, setSidebarOpen] = useState(() => !isMobileViewport());
  const addLiveAgent = (name) => setLiveAgents((names) => [...names, name]);
  const [copiedId, setCopiedId] = useState(null);
  const [rect, setRect] = useState(computeDefaultRect);
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const dragStateRef = useRef(null);
  const resizeStateRef = useRef(null);
  const recognitionRef = useRef(null);
  // The input text at the moment listening started - live speech is
  // appended after this, not after whatever `input` is at render time
  // (interim results fire many times per second and each one replaces the
  // previous interim chunk, so appending onto a stale `input` closure would
  // duplicate text instead of just updating the tail).
  const baseTextRef = useRef("");
  // Identifies this conversation to the backend agent (which keeps its own
  // per-thread memory, including any action awaiting confirmation) - a
  // fresh one each time the dialog is opened, so reopening starts a clean
  // conversation rather than resuming wherever a previous one left off.
  const threadIdRef = useRef(null);
  // The in-flight chat request's AbortController, if any - set right
  // before each postChatQuestion/postChatConfirm call, cleared once it
  // settles. stopGenerating() below aborts whatever's currently in it.
  const abortControllerRef = useRef(null);

  useEffect(() => {
    if (!sending) {
      setBufferingVisible(false);
      return;
    }
    const id = window.setTimeout(
      () => setBufferingVisible(true),
      BUFFERING_SHOW_MS,
    );
    return () => clearTimeout(id);
  }, [sending]);

  useEffect(() => {
    if (!open) {
      setMessages([]);
      setInput("");
      setSending(false);
      return;
    }
    // Focus the input as soon as the dialog opens
    const id = window.setTimeout(() => inputRef.current?.focus(), 50);
    useStore.getState().fetchPublicFeatureFlags();
    return () => clearTimeout(id);
  }, [open]);

  // null (not yet fetched, or fetch failed) defaults to "on" - today's
  // existing behavior, so a flag outage never silently removes the button.
  const voiceInputEnabled = useStore((s) => s.featureFlags?.voice_input_enabled !== false);

  // On mobile, always (re)apply the full-screen sheet rect on open - rather
  // than keep whatever `rect` was last computed/left at. Dragging/resizing
  // are disabled on mobile anyway, so there's no user customization to
  // preserve there, and without this, a `rect` computed once at mount
  // against a desktop-sized viewport (or left over from a desktop session)
  // would keep being used after switching to a narrow viewport - rendering
  // the dialog off-screen/mis-sized, which looked like it "wasn't opening"
  // rather than just being positioned for the wrong viewport. Desktop rects
  // are left untouched here, so dragged/resized position still persists
  // across close/reopen there.
  useEffect(() => {
    if (open && isMobileViewport()) setRect(computeDefaultRect());
  }, [open]);

  // Auto-grow the textarea to fit its content, capped at roughly half the
  // *current* dialog height (not a small fixed px value - that just meant
  // hitting the cap sooner and going back to hiding earlier lines behind
  // an internal scrollbar, the original complaint). Recomputed against
  // `rect.height` too, so resizing the whole dialog raises/lowers the cap
  // along with it. Runs after every change, with the DOM already having
  // committed the new value, so scrollHeight reflects it correctly.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const maxHeight = Math.max(80, rect.height * 0.5);
    el.style.maxHeight = `${maxHeight}px`;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [input, rect.height]);

  const loadThreads = async () => {
    try {
      const r = await axios.get(THREADS_URL);
      setThreads(r.data.threads);
      setThreadsFailed(false);
    } catch {
      setThreadsFailed(true);
    }
  };

  const startNewChat = () => {
    threadIdRef.current = newThreadId();
    setActiveThreadId(threadIdRef.current);
    setThreadStatus("ready");
    setMessages([]);
    if (isMobileViewport()) setSidebarOpen(false);
  };

  const openThread = async (threadId) => {
    if (sending) return;
    threadIdRef.current = threadId;
    setActiveThreadId(threadId);
    setThreadStatus("loading");
    setMessages([]);
    if (isMobileViewport()) setSidebarOpen(false);
    try {
      const r = await axios.get(`${THREADS_URL}/${encodeURIComponent(threadId)}`);
      if (threadIdRef.current !== threadId) return; // another chat was picked meanwhile
      setMessages(toDialogMessages(r.data));
      setThreadStatus("ready");
    } catch {
      if (threadIdRef.current === threadId) setThreadStatus("error");
    }
  };

  const deleteThread = async (threadId) => {
    try {
      await axios.delete(`${THREADS_URL}/${encodeURIComponent(threadId)}`);
    } catch {
      pushChatAlert("Couldn't delete that chat.");
      return;
    }
    if (threadId === threadIdRef.current) startNewChat();
    loadThreads();
  };

  useEffect(() => {
    if (!open) return;
    startNewChat();
    setSidebarOpen(!isMobileViewport());
    loadThreads();
  }, [open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [open, messages, sending, bufferingVisible, syncingDashboard, liveAgents]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const onDragMove = (e) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    // The whole panel must stay fully inside the viewport on every edge -
    // if any part of it (starting with the header, the only grabbable
    // part) lands off-page, there's nothing left on-screen to grab it
    // back with (it can end up behind the browser's own tab bar, etc.).
    const left = Math.min(
      Math.max(drag.baseLeft + (e.clientX - drag.startX), 0),
      window.innerWidth - drag.width,
    );
    const top = Math.min(
      Math.max(drag.baseTop + (e.clientY - drag.startY), 0),
      window.innerHeight - drag.height,
    );
    // Mutate the DOM directly instead of setRect() here - calling setRect
    // on every single pointermove re-renders the whole dialog (every chat
    // bubble, every markdown re-parse) dozens of times a second, which is
    // what actually made dragging feel slow. The panel's position is only
    // committed back to React state once, in endDrag below.
    drag.lastLeft = left;
    drag.lastTop = top;
    const panel = panelRef.current;
    if (panel) {
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    }
  };

  const endDrag = () => {
    const drag = dragStateRef.current;
    if (drag && (drag.lastLeft !== undefined || drag.lastTop !== undefined)) {
      setRect((r) => ({
        ...r,
        left: drag.lastLeft ?? r.left,
        top: drag.lastTop ?? r.top,
      }));
    }
    dragStateRef.current = null;
    document.body.style.cursor = "";
    setIsDragging(false);
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", endDrag);
  };

  // Safety net: if the dialog unmounts mid-drag, don't leave stray
  // window-level listeners behind.
  useEffect(() => endDrag, []);

  const startDrag = (e) => {
    if (e.target.closest("button")) return;
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseLeft: rect.left,
      baseTop: rect.top,
      width: rect.width,
      height: rect.height,
    };
    // Forced on <body> (not just the header) so the cursor stays a closed
    // hand even when a fast drag carries the pointer over other elements
    // with their own cursor styles - the header's CSS `cursor: grab` alone
    // only applies while actually hovering it.
    document.body.style.cursor = "grabbing";
    setIsDragging(true);
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", endDrag);
  };

  // ── Resize: 8 invisible handles (4 edges + 4 corners), each dragged via
  // pointer events so every edge gets its own correct two-arrow cursor -
  // the native CSS `resize` property only ever gives a single corner handle.
  const RESIZE_MIN = 320;
  const resizeCursor = {
    n: "ns-resize",
    s: "ns-resize",
    e: "ew-resize",
    w: "ew-resize",
    ne: "nesw-resize",
    sw: "nesw-resize",
    nw: "nwse-resize",
    se: "nwse-resize",
  };

  const onResizeMove = (e) => {
    const st = resizeStateRef.current;
    if (!st) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    const maxW = Math.min(window.innerWidth * 0.95, 1100);
    const maxH = window.innerHeight * 0.95;

    let { left, top, width, height } = st.base;

    if (st.direction.includes("e")) {
      // East edge moves; west edge (left) is untouched - stays exactly put.
      width = Math.min(Math.max(st.base.width + dx, RESIZE_MIN), maxW);
    }
    if (st.direction.includes("w")) {
      width = Math.min(Math.max(st.base.width - dx, RESIZE_MIN), maxW);
      // Move `left` by exactly the width delta (in the opposite direction)
      // so `left + width` - the east edge - is algebraically constant,
      // regardless of clamping. That's what actually pins the opposite
      // edge in place; relying on flex-centering to do it (the old
      // approach) silently moved both edges together instead.
      left = st.base.left + (st.base.width - width);
    }
    if (st.direction.includes("s")) {
      height = Math.min(Math.max(st.base.height + dy, RESIZE_MIN), maxH);
    }
    if (st.direction.includes("n")) {
      height = Math.min(Math.max(st.base.height - dy, RESIZE_MIN), maxH);
      top = st.base.top + (st.base.height - height);
    }

    // The whole panel must stay fully inside the viewport on every edge -
    // none of it may land behind the browser's own chrome (tab bar, etc.)
    // where there'd be nothing left on-screen to grab/resize from. Shrink
    // from whichever side overflowed instead of letting that edge go
    // out of bounds, so the opposite edge stays pinned wherever possible.
    if (left < 0) {
      width += left;
      left = 0;
    }
    if (top < 0) {
      height += top;
      top = 0;
    }
    if (left + width > window.innerWidth) width = window.innerWidth - left;
    if (top + height > window.innerHeight) height = window.innerHeight - top;
    width = Math.max(width, RESIZE_MIN);
    height = Math.max(height, RESIZE_MIN);

    // Same reasoning as onDragMove above: mutate the DOM directly during
    // the gesture, commit to React state once at the end, so resizing
    // doesn't re-render (and re-parse every message's markdown) on every
    // pointermove.
    st.last = { left, top, width, height };
    const panel = panelRef.current;
    if (panel) {
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.width = `${width}px`;
      panel.style.height = `${height}px`;
    }
  };

  const endResize = () => {
    const st = resizeStateRef.current;
    if (st?.last) setRect(st.last);
    resizeStateRef.current = null;
    document.body.style.cursor = "";
    setIsResizing(false);
    window.removeEventListener("pointermove", onResizeMove);
    window.removeEventListener("pointerup", endResize);
  };

  useEffect(() => endResize, []);

  const startResize = (e, direction) => {
    if (isMobileViewport()) return; // full-screen on mobile - resizing doesn't apply
    e.stopPropagation();
    e.preventDefault();
    resizeStateRef.current = {
      direction,
      startX: e.clientX,
      startY: e.clientY,
      base: { ...rect },
    };
    document.body.style.cursor = resizeCursor[direction];
    setIsResizing(true);
    window.addEventListener("pointermove", onResizeMove);
    window.addEventListener("pointerup", endResize);
  };

  // Stop any in-progress recognition if the dialog closes or unmounts - it
  // otherwise keeps the mic live (and the browser's recording indicator on)
  // with nowhere for the transcript to go.
  useEffect(() => {
    if (!open) {
      recognitionRef.current?.stop();
    }
    return () => recognitionRef.current?.stop();
  }, [open]);

  const stopListening = () => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setIsListening(false);
  };

  const startListening = () => {
    if (!SpeechRecognitionCtor || sending || hasPendingConfirmation) return;
    if (isListening) {
      stopListening();
      return;
    }
    const recognition = new SpeechRecognitionCtor();
    recognition.lang = "en-IN";
    recognition.continuous = true;
    recognition.interimResults = true;
    baseTextRef.current = input ? `${input} ` : "";

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setInput(`${baseTextRef.current}${transcript}`);
    };
    recognition.onerror = (event) => {
      if (event.error !== "no-speech" && event.error !== "aborted") {
        pushChatAlert("Couldn't hear you - check mic permissions and try again.");
      }
      stopListening();
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    setIsListening(true);
    try {
      recognition.start();
    } catch {
      stopListening();
    }
  };

  const copyMessage = async (id, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
    } catch {
      pushChatAlert("Couldn't copy to clipboard");
    }
  };

  // Block sending a new free-text message while a proposed action is
  // awaiting Confirm/Cancel - the backend's conversation is paused there
  // and wouldn't know what to do with an unrelated new question.
  const hasPendingConfirmation = messages.some((m) => m.pendingConfirmation);

  // Return focus to the input once a reply lands, so the user can keep
  // typing without reaching for the mouse - but not while a confirmation
  // is pending, since the input is disabled then.
  useEffect(() => {
    if (sending || hasPendingConfirmation) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(id);
  }, [sending, hasPendingConfirmation]);

  const addAssistantMessage = (answer, pendingConfirmation, risk = null, download = null, agents = []) => {
    setMessages((m) => [
      ...m,
      {
        id: nextMessageId(),
        role: "assistant",
        text: answer,
        ts: Date.now(),
        isError: !pendingConfirmation && isErrorReply(answer),
        pendingConfirmation,
        risk,
        download,
        agents,
      },
    ]);
    // Browsers only allow a file-save prompt to fire from a real user
    // gesture's call stack in some cases, but a direct synchronous call
    // like this (still inside the same async handler chain triggered by
    // the user's Enter/click) is the standard pattern chat UIs use and
    // works across current browsers - no separate "click to download"
    // step needed for the common case. The button rendered below is the
    // fallback for anyone whose browser blocks it.
    if (download) triggerDownload(download);
  };

  const reportChatError = (err) => {
    const msg =
      err?.response?.data?.detail ||
      err?.response?.data?.message ||
      err?.message ||
      "Chat request failed";
    pushChatAlert(typeof msg === "string" ? msg : JSON.stringify(msg));
    addAssistantMessage(
      "Sorry, something went wrong. Try again in a moment.",
      false,
    );
  };

  const pickSuggestion = (suggestion) => {
    if (suggestion.send) return sendUserMessage(suggestion.text);
    setInput(suggestion.text);
    inputRef.current?.focus();
  };

  const sendUserMessage = async (suggestedText) => {
    const q = (suggestedText ?? input).trim();
    if (!q || sending || hasPendingConfirmation || threadStatus !== "ready") return;
    if (isListening) stopListening();
    setInput("");
    setMessages((m) => [
      ...m,
      { id: nextMessageId(), role: "user", text: q, ts: Date.now() },
    ]);
    setSending(true);
    setLiveAgents([]);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      const { answer, pendingConfirmation, risk, download, agents } = await postChatQuestion(
        threadIdRef.current,
        q,
        controller.signal,
        addLiveAgent,
      );
      addAssistantMessage(answer, pendingConfirmation, risk, download, agents);
      setSending(false);
      // Most tools pause for a separate confirm step, but a few (display
      // preferences - dark mode, privacy mode, page size, bank order)
      // apply immediately within this same ask() turn, with no confirm
      // round trip to hang a refresh off of. Since there's no reliable
      // way to tell from here whether this particular answer came from
      // one of those, just refresh whenever nothing is pending - it's a
      // few cheap GETs, harmless when nothing actually changed.
      if (!pendingConfirmation) {
        setSyncingDashboard(true);
        try {
          await useStore.getState().refreshAfterAgentAction();
        } finally {
          setSyncingDashboard(false);
        }
      }
    } catch (err) {
      setSending(false);
      if (isAbortError(err)) return; // user clicked Stop - nothing to report
      reportChatError(err);
    } finally {
      abortControllerRef.current = null;
      loadThreads(); // the title or the order may have changed
    }
  };

  /** Cancels whatever chat request is currently in flight - the backend
   * keeps running it to completion regardless (there's no streaming
   * connection to actually interrupt mid-generation), but the UI stops
   * waiting on it immediately, which is what "Stop" means to the user
   * here. */
  const stopGenerating = () => {
    abortControllerRef.current?.abort();
  };

  /** approve=true/false in response to a message with pendingConfirmation. */
  const respondToConfirmation = async (messageId, approve) => {
    // Lock in the user's choice on that specific bubble immediately (so the
    // Confirm/Cancel buttons disappear right away, even before the network
    // call resolves) rather than leaving them clickable while sending.
    setMessages((m) =>
      m.map((msg) =>
        msg.id === messageId
          ? { ...msg, pendingConfirmation: false, decidedApprove: approve }
          : msg,
      ),
    );
    setSending(true);
    setLiveAgents([]);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      const { answer, pendingConfirmation, risk, download, agents } = await postChatConfirm(
        threadIdRef.current,
        approve,
        controller.signal,
        addLiveAgent,
      );
      addAssistantMessage(answer, pendingConfirmation, risk, download, agents);
      setSending(false);
      // The approved action just wrote to the DB (expense/transfer/tag) -
      // pull fresh banks/expenses/tags so the dashboard updates live
      // instead of requiring a manual reload. Nothing to refresh on a
      // cancel, since the agent never touched the DB for it. Awaited (not
      // fire-and-forget) so syncingDashboard stays accurate.
      if (approve) {
        setSyncingDashboard(true);
        try {
          await useStore.getState().refreshAfterAgentAction();
        } finally {
          setSyncingDashboard(false);
        }
      }
    } catch (err) {
      setSending(false);
      if (isAbortError(err)) return;
      reportChatError(err);
    } finally {
      abortControllerRef.current = null;
      loadThreads(); // the title or the order may have changed
    }
  };

  if (!open) return null;

  return (
    <div className="chat-dialog-overlay">
      <div
        ref={panelRef}
        className={`chat-dialog-panel${isDragging ? " is-dragging" : ""}${isResizing ? " is-resizing" : ""}`}
        role="dialog"
        aria-labelledby="chat-dialog-title"
        style={{
          // Fully explicit position/size (see computeDefaultRect above) -
          // `scale` for the drag/resize lift effect (.is-dragging/
          // .is-resizing below) stays independent of these since it's a
          // separate CSS property from left/top/width/height.
          position: "fixed",
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        }}
      >
        {["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((dir) => (
          <div
            key={dir}
            className={`chat-resize-handle chat-resize-handle--${dir}`}
            onPointerDown={(e) => startResize(e, dir)}
          />
        ))}
        <div className="chat-dialog-header" onPointerDown={startDrag}>
          <button
            type="button"
            className="chat-threads-toggle"
            onClick={() => setSidebarOpen((shown) => !shown)}
            aria-label="Show or hide saved chats"
            aria-expanded={sidebarOpen}
          >
            <Menu size={16} />
          </button>
          <div className="chat-dialog-title-wrap">
            <div className="chat-dialog-icon">₹</div>
            <div>
              <div id="chat-dialog-title" className="chat-dialog-title">
                Money assistant
              </div>
              <div className="chat-dialog-sub">
                {sending ? "Working…" : "Ask anything about your money"}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="dialog-close"
            onClick={onClose}
            aria-label="Close chat"
          >
            ×
          </button>
        </div>

        <div className="chat-dialog-body">
        {sidebarOpen && (
          <button type="button" className="chat-threads-shade" aria-label="Hide saved chats" onClick={() => setSidebarOpen(false)} />
        )}
        {sidebarOpen && (
          <ChatThreadSidebar
            threads={threads}
            activeThreadId={activeThreadId}
            loadFailed={threadsFailed}
            disabled={sending}
            onSelect={openThread}
            onNew={startNewChat}
            onDelete={deleteThread}
          />
        )}
        <div className="chat-dialog-main">
        <div className="chat-dialog-messages" ref={listRef} aria-busy={sending}>
          {threadStatus === "loading" && (
            <div className="chat-thread-status" role="status">Loading chat…</div>
          )}
          {threadStatus === "error" && (
            <div className="chat-thread-status">
              Could not load this chat.
              <button type="button" onClick={() => openThread(activeThreadId)}>Try again</button>
            </div>
          )}
          {threadStatus === "ready" && messages.length === 0 && (
            <div className="chat-empty">
              <h3>What can I help you with?</h3>
              <p>Tap one to start, or type your own.</p>
              <div className="chat-cards">
                {SUGGESTIONS.map((suggestion) => (
                  <button type="button" key={suggestion.title} className="chat-card" onClick={() => pickSuggestion(suggestion)}>
                    <span className="chat-card-icon" aria-hidden>{suggestion.icon}</span>
                    <strong>{suggestion.title}</strong>
                    <small>{suggestion.hint}</small>
                  </button>
                ))}
              </div>
              <p>Changes to your banks and expenses need your approval first.</p>
            </div>
          )}
          {messages.map((m, i) => {
            const grouped = i > 0 && messages[i - 1].role === m.role;
            const isCopied = copiedId === m.id;
            return (
              <Fragment key={m.id}>
                {!grouped && (
                  <div className="chat-time-divider">
                    {formatMessageTime(m.ts)}
                  </div>
                )}
                <div
                  className={`chat-row chat-row--${m.role}${grouped ? " chat-row--grouped" : ""}`}
                >
                  <div className="chat-bubble-col">
                    <div
                      className={`chat-bubble chat-bubble--${m.role}${m.isError ? " chat-bubble--error" : ""}${m.pendingConfirmation ? " chat-bubble--pending" : ""}`}
                    >
                      {m.agents?.length > 0 && (
                        <div className="chat-agents">
                          {m.agents.map((agent, index) => (
                            <span className="chat-agent" key={index}>✓ {agent}</span>
                          ))}
                        </div>
                      )}
                      <div className="chat-bubble-text">
                        {m.role === "assistant" ? renderMarkdown(m.text) : m.text}
                      </div>
                      {m.download && (
                        <button
                          type="button"
                          className="chat-download-btn"
                          onClick={() => triggerDownload(m.download)}
                        >
                          <Download size={13} /> {m.download.filename}
                        </button>
                      )}
                      {m.pendingConfirmation && m.risk?.flagged && (
                        <div className="chat-risk-badge">
                          <AlertTriangle size={13} />
                          <span>
                            This looks unusually large or risky - double
                            check before confirming.
                          </span>
                        </div>
                      )}
                      {m.pendingConfirmation && (
                        <div className="chat-confirm-row">
                          <button
                            type="button"
                            className="chat-confirm-btn chat-confirm-btn--approve"
                            onClick={() => respondToConfirmation(m.id, true)}
                          >
                            <Check size={13} /> Confirm
                          </button>
                          <button
                            type="button"
                            className="chat-confirm-btn chat-confirm-btn--reject"
                            onClick={() => respondToConfirmation(m.id, false)}
                          >
                            <X size={13} /> Cancel
                          </button>
                        </div>
                      )}
                      {m.decidedApprove !== undefined && (
                        <div className="chat-confirm-decided">
                          {m.decidedApprove ? "✓ You confirmed" : "✗ You cancelled"}
                        </div>
                      )}
                      <button
                        type="button"
                        className="chat-bubble-copy"
                        onClick={() => copyMessage(m.id, m.text)}
                        aria-label="Copy message"
                        title="Copy"
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    </div>
                  </div>
                </div>
              </Fragment>
            );
          })}
          {sending &&
            bufferingVisible &&
            (messages.length === 0 ||
              messages[messages.length - 1].role === "user" ||
              // Also covers waiting on a Confirm/Cancel result - the last
              // message there is the proposal bubble itself, now marked
              // decided, not a fresh "user" message.
              messages[messages.length - 1].decidedApprove !== undefined) && (
              <div className="chat-row chat-row--assistant">
                <div
                  className="chat-bubble chat-bubble--assistant chat-bubble--buffering"
                  role="status"
                >
                  {liveAgents.length > 0 && (
                    <span className="chat-agents">
                      {liveAgents.map((agent, index) => (
                        <span className="chat-agent" key={index}>● {agent}</span>
                      ))}
                    </span>
                  )}
                  <span className="chat-typing" aria-label="Getting reply">
                    <i /><i /><i />
                  </span>
                </div>
              </div>
            )}
          {syncingDashboard && (
            <div className="chat-row chat-row--assistant">
              <div
                className="chat-bubble chat-bubble--assistant chat-bubble--buffering"
                role="status"
              >
                <span className="chat-buffer-spinner" aria-hidden />
                <span className="chat-buffer-text">Updating dashboard…</span>
              </div>
            </div>
          )}
        </div>

        {messages.length > 0 && !sending && !hasPendingConfirmation && (
          <div className="chat-chips">
            {SUGGESTIONS.map((suggestion) => (
              <button type="button" key={suggestion.title} onClick={() => pickSuggestion(suggestion)}>
                {suggestion.icon} {suggestion.title}
              </button>
            ))}
          </div>
        )}
        <div className="chat-dialog-footer">
          <textarea
            ref={inputRef}
            className="chat-dialog-input"
            rows={1}
            enterKeyHint="send"
            autoComplete="off"
            autoCorrect="on"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendUserMessage();
              }
            }}
            placeholder={
              hasPendingConfirmation
                ? "Confirm or cancel the action above…"
                : "Type a message…"
            }
            disabled={sending || hasPendingConfirmation}
          />
          {SpeechRecognitionCtor && voiceInputEnabled && (
            <button
              type="button"
              className={`chat-dialog-mic${isListening ? " chat-dialog-mic--active" : ""}`}
              onClick={startListening}
              disabled={sending || hasPendingConfirmation}
              aria-label={isListening ? "Stop voice input" : "Start voice input"}
              title={isListening ? "Stop voice input" : "Speak your message"}
            >
              <Mic size={17} strokeWidth={2.25} />
            </button>
          )}
          {sending ? (
            <button
              type="button"
              className="chat-dialog-send chat-dialog-send--stop"
              onClick={stopGenerating}
              aria-label="Stop generating"
              title="Stop generating"
            >
              <Square size={15} strokeWidth={2.25} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="chat-dialog-send"
              onClick={() => sendUserMessage()}
              disabled={hasPendingConfirmation || !input.trim()}
              aria-label="Send message"
            >
              <Send size={17} strokeWidth={2.25} />
            </button>
          )}
        </div>
        </div>
        </div>
      </div>
    </div>
  );
}
