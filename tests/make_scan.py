"""Makes the scanned letter used to test OCR: tests/fixtures/scan.png (A4 at 200 dpi, greyscale),
and puts the same picture in tests/fixtures/scan.pdf and on page 2 of examples/example.pdf.
python3 tests/make_scan.py"""
import os, random, zlib
import pikepdf
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
W, H = 1654, 2339  # A4 at 200 dpi
LINES = ["Scanned letter for OCR testing", "", "Dear reader,", "this page is only an image of text.",
         "After OCR you should be able to search", "for the word lighthouse and copy it.", "", "Kind regards,", "The test robot"]


def scan():
    rnd = random.Random(7)
    page = Image.new("L", (W, H), 255)
    font = ImageFont.truetype(os.path.join(ROOT, "fonts", "LiberationSerif-Regular.ttf"), 44)
    y = 200
    for line in LINES:
        if line:
            # each line a little crooked, as from a scanner
            box = Image.new("L", (1400, 90), 0)
            ImageDraw.Draw(box).text((10, 10), line, font=font, fill=255)
            box = box.rotate(rnd.uniform(-0.6, 0.6), resample=Image.BICUBIC, expand=False)
            page.paste(0, (150 + rnd.randint(-4, 4), y), box)
        y += 70 if line else 75
    page = page.filter(ImageFilter.GaussianBlur(0.6))
    px = page.load()
    for _ in range(9000):  # a little dust
        x, yy = rnd.randrange(W), rnd.randrange(H)
        px[x, yy] = max(0, px[x, yy] - rnd.randint(30, 90))
    return page


def put(pdf_path, page_no, img):
    pdf = pikepdf.open(pdf_path, allow_overwriting_input=True)
    xobjs = pdf.pages[page_no].Resources.XObject
    name = next(k for k, v in xobjs.items() if v.get("/Subtype") == "/Image")
    im = xobjs[name]
    assert int(im.Width) == W and int(im.Height) == H, (pdf_path, im.Width, im.Height)
    im.write(zlib.compress(img.tobytes(), 9), filter=pikepdf.Name.FlateDecode)
    for k in ("/DecodeParms",):
        if k in im: del im[k]
    pdf.save(pdf_path)


if __name__ == "__main__":
    img = scan()
    img.save(os.path.join(HERE, "fixtures", "scan.png"), optimize=True)
    put(os.path.join(HERE, "fixtures", "scan.pdf"), 0, img)
    put(os.path.join(ROOT, "examples", "example.pdf"), 1, img)
    print("scan.png, scan.pdf and example.pdf page 2 written")
