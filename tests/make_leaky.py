# Builds tests/fixtures/leaky.pdf: a PDF that gives away more than it shows, for the "Safe to send" tests.
# Fake redactions, a white-out with new text on top, a covered photo with GPS, metadata, an author on a
# comment, an attachment, a script, private program data, and an earlier version kept inside the file.
import io, os, re, sys
import pikepdf
from pikepdf import Name, Dictionary, Array, String
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(here, "fixtures", "leaky.pdf")

def company(prefix8):
    return f"{prefix8}{97 - int(prefix8) % 97:02d}"

vat = company("01234567")
vat_txt = f"{vat[:4]}.{vat[4:7]}.{vat[7:]}"

# a photo with camera and GPS details in its Exif block
img = Image.new("RGB", (400, 200), (180, 200, 220))
for x in range(400):
    for y in range(0, 200, 7):
        img.putpixel((x, y), (40, 60, 90))
exif = Image.Exif()
exif[0x010F] = "Apple"
exif[0x0110] = "iPhone 15"
exif[0x8825] = {1: "N", 2: (48.0, 51.0, 30.0), 3: "E", 4: (2.0, 17.0, 40.0)}  # the Eiffel Tower
buf = io.BytesIO()
img.save(buf, "JPEG", quality=85, exif=exif)
jpeg = buf.getvalue()

pdf = pikepdf.new()
font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
photo = pikepdf.Stream(pdf, jpeg)
photo.Type = Name.XObject; photo.Subtype = Name.Image; photo.Width = 400; photo.Height = 200
photo.ColorSpace = Name.DeviceRGB; photo.BitsPerComponent = 8; photo.Filter = Name.DCTDecode
content = f"""
BT /F1 12 Tf 72 760 Td (Contract for Sam Rivera) Tj ET
BT /F1 12 Tf 72 740 Td (IBAN GB82 WEST 1234 5698 7654 32) Tj ET
BT /F1 12 Tf 72 720 Td (National number 85.07.30-033.28) Tj ET
BT /F1 12 Tf 72 700 Td (Mail sam.rivera@example.com or call +44 20 7946 0958) Tj ET
BT /F1 12 Tf 72 680 Td (Company number {vat_txt}) Tj ET
BT /F1 12 Tf 72 640 Td (Salary: 4250 EUR per month) Tj ET
0 g 112 636 150 15 re f
BT /F1 12 Tf 72 610 Td (Old price 900 EUR) Tj ET
1 g 70 606 130 15 re f
0 g BT /F1 12 Tf 72 610 Td (New price 950 EUR) Tj ET
q 200 0 0 100 72 450 cm /Im1 Do Q
0 g 100 480 60 30 re f
BT /F1 12 Tf 72 420 Td (Order number 0012345678 and invoice 2024-001) Tj ET
"""
page = pikepdf.Page(Dictionary(Type=Name.Page, MediaBox=Array([0, 0, 595, 842]),
    Resources=Dictionary(Font=Dictionary(F1=font), XObject=Dictionary(Im1=photo)),
    Contents=pikepdf.Stream(pdf, content.encode("latin-1"))))
pdf.pages.append(page)
p = pdf.pages[0].obj
p.PieceInfo = Dictionary(Illustrator=Dictionary(LastModified=String("D:20240101"), Private=pikepdf.Stream(pdf, b"%AI private editing data")))
note = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([400, 740, 420, 760]), Contents=String("Check the salary"), T=String("Sam Rivera"), Name=Name.Comment))
p.Annots = Array([note])
pdf.Root.OpenAction = Dictionary(S=Name.JavaScript, JS=String("app.alert('Hello');"))
pdf.attachments["notes.txt"] = pikepdf.AttachedFileSpec(pdf, b"Private notes: do not share.", mime_type="text/plain")
with pdf.open_metadata(set_pikepdf_as_editor=False) as meta:
    meta["dc:creator"] = ["Sam Rivera"]
    meta["xmp:CreatorTool"] = "Microsoft Word"
pdf.docinfo[Name.Author] = "Sam Rivera"
pdf.docinfo[Name.Creator] = "Microsoft Word"
pdf.docinfo[Name.Title] = "Salary contract"
buf = io.BytesIO()
pdf.save(buf, object_stream_mode=pikepdf.ObjectStreamMode.disable, compress_streams=True, static_id=True)
data = buf.getvalue()

# an incremental update: a second version of the document information, appended to the end
startxref = int(re.findall(rb"startxref\s+(\d+)", data)[-1])
size = int(re.findall(rb"trailer\s*<<.*?/Size (\d+)", data, re.S)[-1])
root = re.findall(rb"trailer\s*<<.*?/Root (\d+ \d+ R)", data, re.S)[-1]
info_num = size
obj = f"{info_num} 0 obj\n<< /Title (Salary contract, final) /Author (Sam Rivera) /Creator (Microsoft Word) >>\nendobj\n".encode()
off = len(data) + 1
xref_off = off + len(obj)
xref = f"xref\n0 1\n0000000000 65535 f \n{info_num} 1\n{off:010d} 00000 n \n".encode()
trailer = b"trailer\n<< /Size " + str(info_num + 1).encode() + b" /Root " + root + b" /Info " + str(info_num).encode() + b" 0 R /Prev " + str(startxref).encode() + b" >>\nstartxref\n" + str(xref_off).encode() + b"\n%%EOF\n"
data = data + b"\n" + obj + xref + trailer
open(out, "wb").write(data)
print("wrote", out, len(data), "bytes; company number", vat_txt)
