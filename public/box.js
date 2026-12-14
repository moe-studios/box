const $ = (s) => document.querySelector(s);
const drop = $("#drop"),
  pick = $("#file"),
  choose = $("#choose"),
  login = $("#login"),
  logout = $("#logout"),
  statusLine = $("#status"),
  progress = $("progress");
let signedIn = false,
  busy = false;
function session(active) {
  signedIn = active;
  login.hidden = active;
  choose.hidden = logout.hidden = !active;
  $("#title").textContent = active ? "Drop a file here" : "Share a file";
  $("#hint").textContent = active
    ? "or paste a file, up to 95 MiB"
    : "Sign in to upload files up to 95 MiB.";
  if (!active) {
    $("#list").replaceChildren();
    $("#results").hidden = true;
  }
}
async function refresh() {
  try {
    const r = await fetch("/api/session");
    if (!r.ok) throw Error();
    session((await r.json()).signedIn);
  } catch {
    session(false);
    statusLine.textContent =
      "Could not check your session. Reload to try again.";
  }
}
window.addEventListener("pageshow", refresh);
const options = $("fieldset");
try {
  const saved = sessionStorage.getItem("box-ttl");
  for (const input of options.querySelectorAll("input"))
    if (input.value === saved) input.checked = true;
  sessionStorage.removeItem("box-ttl");
} catch {}
login.onclick = () => {
  try {
    sessionStorage.setItem("box-ttl", $("input:checked").value);
  } catch {}
};
logout.onclick = async () => {
  try {
    const r = await fetch("/api/logout", { method: "POST" });
    if (!r.ok && r.status !== 401) throw Error();
    session(false);
    statusLine.textContent = "Signed out of Box.";
  } catch {
    statusLine.textContent = "Sign out failed. Try again.";
  }
};
function result(file, { url, expires }) {
  const row = $("template").content.firstElementChild.cloneNode(true);
  row.querySelector("strong").textContent = file.name;
  const a = row.querySelector("a");
  a.href = url;
  a.textContent = url;
  const copy = row.querySelector(".copy");
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy link"), 1800);
    } catch {
      window.getSelection().selectAllChildren(a);
      statusLine.textContent = "Copy the selected link manually.";
    }
  };
  const del = row.querySelector(".delete");
  del.onclick = async () => {
    if (!confirm("Delete this file and disable the link?")) return;
    try {
      const r = await fetch("/api" + a.pathname, { method: "DELETE" });
      if (!r.ok && r.status !== 404) throw Error();
      row.remove();
      $("#results").hidden = !$("#list").childElementCount;
      statusLine.textContent = "Link removed.";
    } catch {
      statusLine.textContent =
        "Could not delete this file. Check your connection and session.";
    }
  };
  row.querySelector("small").textContent =
    "Expires " + new Date(expires).toLocaleString();
  $("#list").prepend(row);
  $("#results").hidden = false;
}
function send(files) {
  if (busy || !files?.length) return;
  if (!signedIn) {
    statusLine.textContent = "Sign in before dropping a file.";
    return;
  }
  if (files.length !== 1) {
    statusLine.textContent = "Choose one file at a time.";
    return;
  }
  const file = files[0];
  if (file.size > 95 * 1024 * 1024) {
    statusLine.textContent = "Choose a file no larger than 95 MiB.";
    return;
  }
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload");
  xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
  xhr.setRequestHeader("X-Expiry", $("input:checked").value);
  busy = choose.disabled = logout.disabled = options.disabled = true;
  progress.hidden = false;
  progress.value = 0;
  statusLine.textContent = "Uploading " + file.name + "…";
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable && e.total)
      progress.value = (e.loaded / e.total) * 100;
  };
  xhr.onload = () => {
    if (xhr.status === 401) session(false);
    if (xhr.status === 201) {
      try {
        result(file, JSON.parse(xhr.responseText));
        statusLine.textContent = "Link ready.";
        return;
      } catch {}
    }
    statusLine.textContent = xhr
      .getResponseHeader("content-type")
      ?.startsWith("text/plain")
      ? xhr.responseText.slice(0, 150)
      : "Upload failed. Try again.";
  };
  xhr.onerror = () => {
    statusLine.textContent =
      "Upload interrupted. Check your connection and try again.";
  };
  xhr.onloadend = () => {
    busy = choose.disabled = logout.disabled = options.disabled = false;
    progress.hidden = true;
  };
  xhr.send(file);
}
choose.onclick = () => pick.click();
pick.onchange = () => {
  send(pick.files);
  pick.value = "";
};
window.ondragover = (e) => {
  e.preventDefault();
  if (!busy && signedIn) drop.classList.add("active");
};
window.ondragleave = (e) => {
  if (!e.relatedTarget) drop.classList.remove("active");
};
window.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove("active");
  send(e.dataTransfer.files);
};
window.onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault();
    send(e.clipboardData.files);
  }
};
