// Build a small PDF without external tools or downloaded files. Without text, each page is blank.
export const makePdf = (pages, withText = true) =>
  drawPdf(
    Array.from({ length: pages }, (_, i) => (withText ? `BT /F1 24 Tf 72 720 Td (Page ${i + 1} content) Tj ET` : "")),
  );

/** Build a PDF with one page for each content stream. /F1 is upright, /F2 is italic, and /X1 is a form that draws a word. */
export function drawPdf(contents) {
  const font = (name) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} >>`;
  const fonts = "/Font << /F1 3 0 R /F2 4 0 R >>";
  const form = "BT /F1 12 Tf 300 700 Td (formed) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    font("Helvetica"),
    font("Times-Italic"),
    `<< /Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << ${fonts} >> /Length ${form.length} >>\nstream\n${form}\nendstream`,
  ];
  const kids = [];
  for (const content of contents) {
    const obj = objects.length + 1;
    kids.push(`${obj} 0 R`);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << ${fonts} /XObject << /X1 5 0 R >> >> /Contents ${obj + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${contents.length} >>`;
  let body = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(body.length).padStart(10, "0")} 00000 n \n`);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return new TextEncoder().encode(
    body +
      `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
  );
}
