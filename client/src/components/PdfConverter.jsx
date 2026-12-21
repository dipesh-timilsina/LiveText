import { useRef, useState } from "react";

export default function PdfConverter({ onShare, onCreateRoomAndShare, hasRoom = false }) {
  const [items, setItems] = useState([]);
  const [orientation, setOrientation] = useState("portrait");
  const [pageMode, setPageMode] = useState("fit");
  const [pdfName, setPdfName] = useState("synctext-images");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [created, setCreated] = useState(false);
  const input = useRef(null);

  const add = (e) => {
    const selected = Array.from(e.target.files || []);
    const valid = selected.filter(f => f.type.startsWith("image/") && f.size <= 25 * 1024 * 1024);
    e.target.value = "";
    if (selected.length !== valid.length) setMessage("Some files were skipped. Images must be 25 MB or smaller.");
    setItems(old => [...old, ...valid.map(file => ({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) }))]);
    setCreated(false);
  };

  const remove = id => setItems(old => {
    const item = old.find(x => x.id === id);
    if (item) URL.revokeObjectURL(item.url);
    return old.filter(x => x.id !== id);
  });

  const move = (i, d) => setItems(old => {
    const n = [...old], j = i + d;
    if (j < 0 || j >= n.length) return old;
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  const createPdf = async () => {
    const JsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!JsPDF) throw new Error("PDF library did not load. Refresh and try again.");
    const pdf = new JsPDF({ orientation, unit: "mm", format: "a4", compress: true });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 8, gap = 4;
    const usableW = pageW - margin * 2, usableH = pageH - margin * 2;
    let x = margin, y = margin, rowH = 0, pageHasImage = false;

    for (const item of items) {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          resolve({ data: canvas.toDataURL("image/jpeg", 0.94), width: img.naturalWidth, height: img.naturalHeight });
        };
        img.onerror = reject;
        img.src = item.url;
      });

      const naturalW = image.width * 25.4 / 96;
      const naturalH = image.height * 25.4 / 96;
      const scale = Math.min(1, usableW / naturalW, usableH / naturalH);
      const w = naturalW * scale, h = naturalH * scale;

      if (pageMode === "separate") {
        if (pageHasImage) pdf.addPage("a4", orientation);
        pdf.addImage(image.data, "JPEG", (pageW - w) / 2, (pageH - h) / 2, w, h, undefined, "FAST");
        pageHasImage = true;
        continue;
      }

      if (x + w > margin + usableW + 0.01) {
        x = margin;
        y += rowH + gap;
        rowH = 0;
      }
      if (y + h > margin + usableH + 0.01) {
        pdf.addPage("a4", orientation);
        x = margin;
        y = margin;
        rowH = 0;
        pageHasImage = false;
      }
      pdf.addImage(image.data, "JPEG", x, y, w, h, undefined, "FAST");
      x += w + gap;
      rowH = Math.max(rowH, h);
      pageHasImage = true;
    }

    const safeName = (pdfName.trim() || "synctext-images").replace(/\.pdf$/i, "").replace(/[:*?"<>|]/g, "-").split(String.fromCharCode(47)).join("-").split(String.fromCharCode(92)).join("-");
    return { blob: pdf.output("blob"), filename: safeName + ".pdf" };
  };

  const downloadPdf = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const runAction = async (action) => {
    if (!items.length) return;
    setBusy(true);
    setMessage("");
    try {
      const { blob, filename } = await createPdf();
      if (action === "download" || action === "both") downloadPdf(blob, filename);
      if (action === "share" || action === "both") {
        if (hasRoom) await onShare(blob, filename);
        else await onCreateRoomAndShare(blob, filename);
      }
      setCreated(true);
      setMessage(action === "download"
        ? "PDF created. Your download should begin shortly."
        : action === "both"
          ? "PDF downloaded and shared successfully."
          : "PDF shared successfully in the room.");
    } catch (err) {
      setMessage(err.message || "Could not create the PDF. Try smaller images.");
    } finally {
      setBusy(false);
    }
  };

  const startAnother = () => {
    items.forEach(item => URL.revokeObjectURL(item.url));
    setItems([]);
    setCreated(false);
    setMessage("");
    setPdfName("synctext-images");
    if (input.current) input.current.value = "";
  };

  return <section className="pdf-tool">
    <div className="pdf-tool-heading">
      <div><h2>Images to PDF</h2><p>Create a PDF to download, share in a room, or do both.</p></div>
      <span className="pdf-tool-icon">PDF</span>
    </div>
    {!created ? <>
      <button className="secondary pdf-select" onClick={() => input.current?.click()}>+ Select Images</button>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={add}/>
      {items.length > 0 && <>
        <div className="pdf-settings">
          <label>Orientation<select value={orientation} onChange={e => setOrientation(e.target.value)}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
          <label>Image layout<select value={pageMode} onChange={e => setPageMode(e.target.value)}><option value="fit">Multiple images per page (fit when possible)</option><option value="separate">Each image on a separate page</option></select></label>
          <label className="pdf-name-field">PDF file name<input type="text" value={pdfName} onChange={e => setPdfName(e.target.value)} placeholder="Enter PDF name" maxLength={100}/></label>
        </div>
        <div className="pdf-image-list">{items.map((item, i) => <div className="pdf-image-item" key={item.id}>
          <img src={item.url} alt="Selected image"/>
          <div className="pdf-image-name"><strong>{i + 1}. {item.file.name}</strong><small>{(item.file.size / 1048576).toFixed(2)} MB</small></div>
          <div className="pdf-image-actions">
            <button className="secondary" onClick={() => move(i, -1)} disabled={!i}>↑</button>
            <button className="secondary" onClick={() => move(i, 1)} disabled={i === items.length - 1}>↓</button>
            <button className="delete-button" onClick={() => remove(item.id)}>Remove</button>
          </div>
        </div>)}</div>
        <div className="pdf-bottom">
          <small>{items.length} image(s) · {pageMode === "fit" ? "multiple per page where they fit" : "one image per page"} · original proportions preserved</small>
          <div className="pdf-action-buttons">
            <button className="secondary" onClick={() => runAction("download")} disabled={busy}>{busy ? "Working..." : "Download PDF"}</button>
            <button className="primary" onClick={() => runAction("share")} disabled={busy}>{hasRoom ? "Share in Room" : "Create Room & Share"}</button>
            <button className="primary" onClick={() => runAction("both")} disabled={busy}>{hasRoom ? "Download + Share" : "Create Room + Download"}</button>
          </div>
        </div>
      </>}
    </> : <div className="pdf-created">
      <p>Your PDF action is complete. {hasRoom ? "The shared copy is listed under Shared Files." : "You can now share it by creating a room."}</p>
      <button className="primary" onClick={startAnother}>Make Another PDF</button>
    </div>}
    {message && <div className="message">{message}</div>}
  </section>;
}
