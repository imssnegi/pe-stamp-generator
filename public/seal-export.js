// Serialization for the subset of Canvas 2D used by the stamp renderer.
const SealExport = (() => {
  const xml = value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
  const n = x => Number(x.toFixed(5));
  const point = (x, y) => n(x) + " " + n(y);
  const properties = ["transform", "fillStyle", "strokeStyle", "lineWidth", "lineJoin",
    "lineCap", "dash", "font", "textAlign", "textBaseline"];

  class SvgContext {
    constructor(metrics) {
      this.metrics = metrics;
      this.stack = [];
      this.parts = [];
      this.transform = "";
      this.lineWidth = 1;
      this.lineCap = "butt";
      this.lineJoin = "miter";
      this.beginPath();
    }
    save() { this.stack.push(Object.fromEntries(properties.map(k => [k, this[k]]))); }
    restore() { Object.assign(this, this.stack.pop()); }
    translate(x, y) { this.transform += " translate(" + point(x,y) + ")"; }
    scale(x, y) { this.transform += " scale(" + point(x,y) + ")"; }
    rotate(a) { this.transform += " rotate(" + n(a * 180 / Math.PI) + ")"; }
    setLineDash(pattern) { this.dash = pattern.join(" "); }
    beginPath() { this.path = ""; }
    moveTo(x, y) { this.path += "M" + point(x,y); }
    lineTo(x, y) { this.path += "L" + point(x,y); }
    closePath() { this.path += "Z"; }
    quadraticCurveTo(...p) { this.path += "Q" + p.map(n).join(" "); }
    bezierCurveTo(...p) { this.path += "C" + p.map(n).join(" "); }
    arc(x, y, r, start, end, ccw = false) {
      const at = angle => point(x + r * Math.cos(angle), y + r * Math.sin(angle));
      this.path += (this.path && !this.path.endsWith("Z") ? "L" : "M") + at(start);
      // A complete circle needs two arcs, as its start and end coincide.
      const half = "A" + point(r, r) + " 0 0 " + (ccw ? "0 " : "1 ");
      this.path += half + at((start + end) / 2) + half + at(end);
    }
    attrs(stroke) {
      const transform = ' transform="' + this.transform.trim() + '"';
      if (!stroke) return transform + ' fill="' + xml(this.fillStyle) + '"';
      return transform + ' fill="none" stroke="' + xml(this.strokeStyle) + '" stroke-width="' +
        this.lineWidth + '" stroke-linecap="' + this.lineCap + '" stroke-linejoin="' +
        this.lineJoin + '"' + (this.dash ? ' stroke-dasharray="' + this.dash + '"' : "");
    }
    stroke() { this.parts.push('<path d="' + this.path + '"' + this.attrs(true) + '/>'); }
    fill() { this.parts.push('<path d="' + this.path + '"' + this.attrs(false) + '/>'); }
    rect(x, y, w, h) {
      return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"';
    }
    fillRect(...args) { this.parts.push(this.rect(...args) + this.attrs(false) + '/>'); }
    strokeRect(...args) { this.parts.push(this.rect(...args) + this.attrs(true) + '/>'); }
    clearRect(x, y, w, h) {
      if (!this.parts.length) return;
      // Pennsylvania clears the background behind the name band.
      this.parts = ['<mask id="band" maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="1000">' +
        '<rect width="1000" height="1000" fill="white"/>' + this.rect(x,y,w,h) +
        ' transform="' + this.transform.trim() + '" fill="black"/></mask>',
        '<g mask="url(#band)">', ...this.parts, '</g>'];
    }
    measureText(value) {
      this.metrics.font = this.font;
      return this.metrics.measureText(value);
    }
    fillText(value, x, y) {
      const [, weight, size, family] = /^(\d+) ([\d.]+)px (.+)$/.exec(this.font);
      const anchor = this.textAlign === "center" ? "middle" : this.textAlign === "right" ? "end" : "start";
      this.parts.push('<text x="' + x + '" y="' + y + '" font-family="' + xml(family) +
        '" font-weight="' + weight + '" font-size="' + size + '" text-anchor="' + anchor +
        '" xml:space="preserve"' + this.attrs(false) + '>' + xml(value) + '</text>');
    }
    serialize(width, height, logicalHeight) {
      return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + 'in" height="' +
        height + 'in" viewBox="0 0 1000 ' + logicalHeight + '">\n' + this.parts.join("\n") + '\n</svg>';
    }
  }

  // Browser canvas encoders normally write 96 dpi regardless of pixel count.
  function pngDensity(bytes, dpi) {
    const chunk = new Uint8Array(21);
    const data = new DataView(chunk.buffer);
    data.setUint32(0, 9);
    chunk.set([112,72,89,115], 4); // pHYs
    data.setUint32(8, Math.round(dpi / 0.0254));
    data.setUint32(12, data.getUint32(8));
    chunk[16] = 1;
    let crc = 0xffffffff;
    for (const byte of chunk.subarray(4,17)) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    data.setUint32(17, ~crc);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let start = 33; // signature and IHDR
    while (start + 12 <= bytes.length) {
      const type = view.getUint32(start + 4);
      if (type === 0x70485973 || type === 0x49444154) { // pHYs or first IDAT
        const skip = type === 0x70485973 ? view.getUint32(start) + 12 : 0;
        return new Blob([bytes.subarray(0,start), chunk, bytes.subarray(start + skip)], {type:"image/png"});
      }
      start += view.getUint32(start) + 12;
    }
    throw new Error("Invalid PNG");
  }

  async function withDensity(blob, dpi) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (blob.type === "image/png") return pngDensity(bytes, dpi);
    if (blob.type !== "image/jpeg") throw new Error("Unsupported image format");
    const jfif = [255,224,0,16,74,70,73,70,0,1,1,1,dpi >> 8,dpi & 255,dpi >> 8,dpi & 255,0,0];
    if (bytes[2] === 255 && bytes[3] === 224 && String.fromCharCode(...bytes.slice(6,11)) === "JFIF\0") {
      bytes.set(jfif.slice(11,16), 13);
      return new Blob([bytes], {type:blob.type});
    }
    return new Blob([bytes.slice(0,2), new Uint8Array(jfif), bytes.slice(2)], {type:blob.type});
  }

  // One page at exact physical size. Embed the canvas JPEG without recompression.
  function pdf(jpeg, {width, height, inchesW, inchesH}) {
    const w = n(inchesW * 72), h = n(inchesH * 72);
    const content = "q\n" + w + " 0 0 " + h + " 0 0 cm\n/Seal Do\nQ\n";
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + w + " " + h +
        "] /Resources << /XObject << /Seal 4 0 R >> >> /Contents 5 0 R >>",
      new Blob(["<< /Type /XObject /Subtype /Image /Width " + width + " /Height " + height +
        " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.size +
        " >>\nstream\n", jpeg, "\nendstream"]),
      "<< /Length " + content.length + " >>\nstream\n" + content + "endstream"
    ];
    const parts = [new Blob(["%PDF-1.4\n%", new Uint8Array([255,255,255,255]), "\n"])];
    let offset = parts[0].size;
    let xref = "xref\n0 6\n0000000000 65535 f \n";
    objects.forEach((obj, i) => {
      const part = new Blob([(i + 1) + " 0 obj\n", obj, "\nendobj\n"]);
      parts.push(part);
      xref += String(offset).padStart(10,"0") + " 00000 n \n";
      offset += part.size;
    });
    return new Blob([...parts, xref, "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + offset +
      "\n%%EOF\n"], {type:"application/pdf"});
  }

  return {SvgContext, withDensity, pdf};
})();
