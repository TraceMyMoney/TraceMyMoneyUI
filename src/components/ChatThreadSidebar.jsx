import React, { useState } from "react";
import { Plus, Trash2 } from "lucide-react";

const dayGroup = (value) => {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const time = new Date(value).getTime();
  if (time >= startOfToday) return "Today";
  if (time >= startOfToday - 86400000) return "Yesterday";
  if (time >= startOfToday - 7 * 86400000) return "Previous 7 days";
  return "Older";
};

/** The list of saved chats. Deleting takes two clicks on the same chat. */
export default function ChatThreadSidebar({
  threads,
  activeThreadId,
  loadFailed,
  disabled,
  onSelect,
  onNew,
  onDelete,
}) {
  const [confirmingId, setConfirmingId] = useState(null);
  const [search, setSearch] = useState("");
  const shownThreads = threads.filter((thread) =>
    (thread.title || "").toLowerCase().includes(search.trim().toLowerCase()),
  );
  let previousGroup = null;

  return (
    <aside className="chat-threads">
      <button type="button" className="chat-threads-new" onClick={onNew} disabled={disabled}>
        <Plus size={14} /> New chat
      </button>
      <input
        type="search"
        className="chat-threads-search"
        placeholder="Search chats"
        aria-label="Search chats"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="chat-threads-list">
        {!loadFailed && threads.length > 0 && shownThreads.length === 0 && (
          <div className="chat-threads-note">No chat matches.</div>
        )}
        {loadFailed && <div className="chat-threads-note">Could not load your chats.</div>}
        {!loadFailed && threads.length === 0 && (
          <div className="chat-threads-note">No saved chats yet.</div>
        )}
        {shownThreads.map((thread) => {
          const group = dayGroup(thread.updated_at);
          const showGroup = group !== previousGroup;
          previousGroup = group;
          const confirming = confirmingId === thread.thread_id;
          return (
            <React.Fragment key={thread.thread_id}>
              {showGroup && <div className="chat-threads-group">{group}</div>}
              <div
                className={`chat-thread${thread.thread_id === activeThreadId ? " is-active" : ""}`}
                onMouseLeave={() => setConfirmingId(null)}
              >
                <button
                  type="button"
                  className="chat-thread-open"
                  onClick={() => onSelect(thread.thread_id)}
                  disabled={disabled}
                  title={thread.title}
                >
                  {thread.title}
                </button>
                <button
                  type="button"
                  className={`chat-thread-delete${confirming ? " is-confirming" : ""}`}
                  onClick={() => {
                    if (!confirming) return setConfirmingId(thread.thread_id);
                    setConfirmingId(null);
                    onDelete(thread.thread_id);
                  }}
                  disabled={disabled}
                  aria-label={confirming ? "Confirm delete" : "Delete chat"}
                >
                  {confirming ? "Delete?" : <Trash2 size={13} />}
                </button>
              </div>
            </React.Fragment>
          );
        })}
      </div>
      <div className="chat-threads-footnote">Chats unused for 30 days are deleted.</div>
    </aside>
  );
}
