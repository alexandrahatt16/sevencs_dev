// Chat page logic. All text from the server is shown with textContent (never as HTML).
(() => {
  const $ = (id) => document.getElementById(id);
  const messagesEl = $("messages");
  const input = $("input");
  const sendBtn = $("sendBtn");
  const undoBtn = $("undoBtn");
  const frame = $("previewFrame");
  const previewStatus = $("previewStatus");
  const STORE = "sevencs-editor-chat";
  const REBUILD_SECONDS = 60;

  let history = [];
  let busy = false;
  let previewUrl = "";
  let countdown = null;

  try { history = JSON.parse(sessionStorage.getItem(STORE) || "[]"); } catch { history = []; }

  function save() { sessionStorage.setItem(STORE, JSON.stringify(history)); }

  function addMsg(kind, text, link) {
    const div = document.createElement("div");
    div.className = `msg msg--${kind}`;
    div.textContent = text;
    if (link) {
      div.append(" ");
      const a = document.createElement("a");
      a.href = link.href; a.textContent = link.text; a.target = "_blank"; a.rel = "noopener noreferrer";
      div.append(a);
    }
    messagesEl.append(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function reloadPreview() {
    if (!previewUrl) return;
    const u = new URL(previewUrl);
    u.searchParams.set("_", Date.now().toString()); // bypass cache
    frame.src = u.toString();
  }

  function startRebuildCountdown() {
    clearInterval(countdown);
    let left = REBUILD_SECONDS;
    previewStatus.textContent = `Forhåndsvisningen oppdateres om ca. ${left} sekunder …`;
    countdown = setInterval(() => {
      left -= 1;
      if (left > 0) {
        previewStatus.textContent = `Forhåndsvisningen oppdateres om ca. ${left} sekunder …`;
        return;
      }
      clearInterval(countdown);
      previewStatus.textContent = "Forhåndsvisning (testversjon), oppdatert";
      reloadPreview();
    }, 1000);
  }

  async function api(path, body) {
    const res = await fetch(path, body === undefined
      ? { credentials: "same-origin" }
      : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || `Feil fra serveren (${res.status}).`);
    return data;
  }

  async function refreshStatus() {
    try {
      const s = await api("/api/status");
      $("who").textContent = s.email || "";
      undoBtn.disabled = !s.canUndo || busy;
      if (s.previewUrl && s.previewUrl !== previewUrl) {
        previewUrl = s.previewUrl;
        $("openPreview").href = previewUrl;
        reloadPreview();
      }
    } catch (e) {
      addMsg("error", e.message);
    }
  }

  function setBusy(b) {
    busy = b;
    sendBtn.disabled = b;
    input.disabled = b;
    undoBtn.disabled = true;
    if (!b) { input.focus(); refreshStatus(); }
  }

  async function send(text) {
    history.push({ role: "user", content: text });
    save();
    addMsg("user", text);
    const working = addMsg("working", "Jobber med det … (kan ta opptil et minutt)");
    setBusy(true);
    try {
      const r = await api("/api/chat", { messages: history });
      working.remove();
      history.push({ role: "assistant", content: r.reply });
      save();
      addMsg("assistant", r.reply);
      if (r.rejected) addMsg("error", r.rejected);
      if (r.changed) {
        addMsg("ok", "Endringen er lagret i testversjonen.", { href: r.commit.url, text: "Se detaljer" });
        startRebuildCountdown();
      }
    } catch (e) {
      working.remove();
      history.pop(); // let her send the same message again
      save();
      addMsg("error", e.message);
      input.value = text;
    } finally {
      setBusy(false);
    }
  }

  $("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = "";
    send(text);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("composer").requestSubmit();
    }
  });

  undoBtn.addEventListener("click", async () => {
    if (!confirm("Vil du angre den siste endringen?")) return;
    setBusy(true);
    try {
      const r = await api("/api/undo", {});
      addMsg("ok", `Angret: «${r.undone}».`, { href: r.commit.url, text: "Se detaljer" });
      history.push(
        { role: "user", content: "(Jeg trykket på «Angre siste endring».)" },
        { role: "assistant", content: `Den siste endringen («${r.undone}») er angret.` },
      );
      save();
      startRebuildCountdown();
    } catch (e) {
      addMsg("error", e.message);
    } finally {
      setBusy(false);
    }
  });

  $("newChatBtn").addEventListener("click", () => {
    if (!confirm("Starte en ny samtale? Endringer som er gjort blir ikke borte.")) return;
    history = [];
    save();
    location.reload();
  });

  $("reloadBtn").addEventListener("click", reloadPreview);

  // Restore an ongoing conversation after a page reload.
  for (const m of history) addMsg(m.role === "user" ? "user" : "assistant", m.content);
  refreshStatus();
})();
