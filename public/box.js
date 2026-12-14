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
    ? "or paste a file, up to 10 GiB"
    : "Sign in to upload files up to 10 GiB.";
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
async function api(action, headers, body, signal) {
  const r = await fetch("/api/" + action, {
    method: "POST",
    headers,
    body,
    signal,
  });
  if (!r.ok) {
    if (r.status === 401) session(false);
    const message = r.headers.get("content-type")?.startsWith("text/plain")
      ? (await r.text()).slice(0, 150)
      : "Upload failed. Try again.";
    throw Object.assign(new Error(message), {
      permanent: r.status < 500 && r.status !== 408,
    });
  }
  if (r.status !== 204) return r.json();
}
async function retry(task, signal) {
  for (let n = 0; ; n++) {
    signal.throwIfAborted();
    try {
      return await task();
    } catch (err) {
      if (err.permanent || signal.aborted || n === 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, 600 * 2 ** n));
    }
  }
}
function put(url, blob, report, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.timeout = 15 * 60 * 1000;
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.upload.onprogress = (e) => report(e.loaded);
    const fail = () =>
      reject(
        new Error("Part upload failed. Check your connection and try again."),
      );
    xhr.onabort = xhr.onerror = xhr.ontimeout = fail;
    xhr.onload = () => {
      const tag = xhr.getResponseHeader("ETag")?.replace(/^"|"$/g, "");
      if (xhr.status !== 200 || !tag) return fail();
      report(blob.size);
      resolve(tag);
    };
    xhr.send(blob);
  });
}
async function direct(file, headers) {
  // Empty files have no parts. Keep the original same-origin endpoint for these.
  if (!file.size) return api("upload", headers, file);
  const { ticket, partSize } = await api("start", {
    ...headers,
    "X-Size": String(file.size),
  });
  const auth = { "X-Ticket": ticket };
  const count = Math.ceil(file.size / partSize),
    tags = new Array(count),
    loaded = new Array(count).fill(0);
  const controller = new AbortController(),
    signal = controller.signal;
  let next = 0;
  async function lane() {
    while (next < count) {
      const i = next++,
        chunk = file.slice(i * partSize, (i + 1) * partSize);
      function report(bytes) {
        loaded[i] = bytes;
        progress.value =
          (100 * loaded.reduce((sum, v) => sum + v, 0)) / file.size;
      }
      tags[i] = await retry(async () => {
        report(0);
        const { url } = await api(
          "part",
          { ...auth, "X-Part": String(i + 1) },
          undefined,
          signal,
        );
        return put(url, chunk, report, signal);
      }, signal);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(count, 4) }, lane));
    statusLine.textContent = "Creating link…";
    return await retry(
      () => api("complete", auth, JSON.stringify(tags), signal),
      signal,
    );
  } catch (err) {
    controller.abort();
    await api("abort", auth).catch(() => {});
    throw err;
  }
}
async function send(files) {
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
  if (file.size > 10 * 1024 ** 3) {
    statusLine.textContent = "Choose a file no larger than 10 GiB.";
    return;
  }
  busy = choose.disabled = logout.disabled = options.disabled = true;
  progress.hidden = false;
  progress.value = 0;
  statusLine.textContent = "Uploading " + file.name + "…";
  try {
    const share = await direct(file, {
      "X-Filename": encodeURIComponent(file.name),
      "X-Expiry": $("input:checked").value,
    });
    result(file, share);
    statusLine.textContent = "Link ready.";
  } catch (err) {
    statusLine.textContent =
      err instanceof TypeError
        ? "Upload interrupted. Check your connection and try again."
        : err.message;
  } finally {
    busy = choose.disabled = logout.disabled = options.disabled = false;
    progress.hidden = true;
  }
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
