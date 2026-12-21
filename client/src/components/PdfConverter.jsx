import { useRef, useState } from "react";

export default function PdfConverter() {
  const [items, setItems] = useState([]);
  const [orientation, setOrientation] = useState("portrait");
  const [fit, setFit] = useState("contain");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef(null);
  const add = (e) => {
    const files = Array.from(e.target.files || []).filter(f => f.type.startsWith("image/") && f.size <= 25*1024*1024);
    e.target.value = "";
    setItems(old => [...old, ...files.map(file => ({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) }))]);
  };
  const remove = id => setItems(old => { const item=old.find(x=>x.id===id); if(item) URL.revokeObjectURL(item.url); return old.filter(x=>x.id!==id); });
  const move = (i,d) => setItems(old => { const n=[...old], j=i+d; if(j<0||j>=n.length)return old; [n[i],n[j]]=[n[j],n[i]]; return n; });
  const convert = async () => {
    const JsPDF=window.jspdf && window.jspdf.jsPDF;
    if(!JsPDF){setMessage("PDF library did not load. Refresh and try again.");return;}
    if(!items.length)return;
    setBusy(true); setMessage("");
    try {
      const pdf=new JsPDF({orientation,unit:"mm",format:"a4",compress:true});
      const pw=pdf.internal.pageSize.getWidth(), ph=pdf.internal.pageSize.getHeight(), margin=8;
      for(let i=0;i<items.length;i++){
        if(i)pdf.addPage("a4",orientation);
        const data=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>{const c=document.createElement("canvas");c.width=img.naturalWidth;c.height=img.naturalHeight;const ctx=c.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0);resolve(c.toDataURL("image/jpeg",.94));};img.onerror=reject;img.src=items[i].url;});
        const img=new Image(); await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;img.src=data;});
        const maxW=pw-2*margin,maxH=ph-2*margin,ratio=img.naturalWidth/img.naturalHeight;
        let w=maxW,h=maxH;
        if(fit==="contain"){if(w/h>ratio)w=h*ratio;else h=w/ratio;}else{if(w/h<ratio)w=h*ratio;else h=w/ratio;}
        pdf.addImage(data,"JPEG",(pw-w)/2,(ph-h)/2,w,h,undefined,"FAST");
      }
      pdf.save("synctext-images.pdf"); setMessage("PDF created with "+items.length+" page(s).");
    } catch(err){setMessage("Could not create PDF. Try smaller images.");} finally{setBusy(false);}
  };
  return <section className="pdf-tool">
    <div className="pdf-tool-heading"><div><h2>Images to PDF</h2><p>Combine images into one PDF. Conversion happens in your browser.</p></div><span className="pdf-tool-icon">PDF</span></div>
    <button className="secondary pdf-select" onClick={()=>input.current&&input.current.click()}>+ Select Images</button>
    <input ref={input} type="file" accept="image/*" multiple hidden onChange={add}/>
    {items.length>0 && <><div className="pdf-settings">
      <label>Page size<select disabled><option>A4</option></select></label>
      <label>Orientation<select value={orientation} onChange={e=>setOrientation(e.target.value)}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
      <label>Image fit<select value={fit} onChange={e=>setFit(e.target.value)}><option value="contain">Fit in page (no crop)</option><option value="cover">Fill page (crop edges)</option></select></label>
    </div><div className="pdf-image-list">{items.map((item,i)=><div className="pdf-image-item" key={item.id}>
      <img src={item.url} alt="Selected image"/><div className="pdf-image-name"><strong>{i+1}. {item.file.name}</strong><small>{(item.file.size/1048576).toFixed(2)} MB</small></div>
      <div className="pdf-image-actions"><button className="secondary" onClick={()=>move(i,-1)} disabled={!i}>↑</button><button className="secondary" onClick={()=>move(i,1)} disabled={i===items.length-1}>↓</button><button className="delete-button" onClick={()=>remove(item.id)}>Remove</button></div>
    </div>)}</div><div className="pdf-bottom"><small>{items.length} image(s) · one image per page</small><button className="primary" onClick={convert} disabled={busy}>{busy?"Creating PDF...":"Convert & Download PDF"}</button></div></>}
    {message && <div className="message">{message}</div>}
  </section>;
}