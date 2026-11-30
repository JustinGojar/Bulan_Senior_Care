"""Render fictional OSCA fixtures for the osca:add-demo-residents Artisan command."""
import json
import random
import sys
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

ASSETS = Path(__file__).parent
MALE = "Antonio Benjamin Carlos Danilo Eduardo Ernesto Felipe Francisco Gregorio Isidro Jose Lorenzo Manuel Pedro Ramon Ricardo Roberto Salvador Teodoro Vicente".split()
FEMALE = "Adela Anita Aurora Carmen Catalina Corazon Elena Elisa Estrella Gloria Josefina Leonor Lourdes Lucia Marcela Maria Milagros Pilar Remedios Rosario".split()
SURNAMES = "Abad Aguilar Alonzo Bautista Bitara Bonifacio Castillo Cruz Delgado Dematera Diaz Encinas Espino Flores Fortes Garcia Gomez Grajo Hernandez Hubilla Javier Lagman Lasala Lopez Mendoza Miranda Navarro Ocampo Ortega Ramos Reyes Rivera Robles Salazar Santos Santiago Tolentino Vargas Villanueva Zamora".split()
NAVY = "#203b60"
GOLD = "#d6aa45"
INK = "#192433"


def shift_year(day, years):
    try:
        return day.replace(year=day.year + years)
    except ValueError:  # Leap-day anniversary
        return day.replace(year=day.year + years, day=28)


def certificate(path, r, rng):
    c = Canvas(str(path), pagesize=A4, invariant=True)
    w, h = A4
    c.setTitle("Specimen birth certificate - " + r["osca_id_number"])

    def label(x, y, value, size=10, bold=False, color=INK):
        c.setFillColor(HexColor(color))
        c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        c.drawString(x, h-y, str(value))

    def section(y, title, rows):
        c.setFillColor(HexColor(NAVY))
        c.rect(34, h-y-21, w-68, 21, fill=1, stroke=0)
        label(42, y+15, title, 11, True, "#ffffff")
        for i, row in enumerate(rows):
            for j, (key, value) in enumerate(row):
                x = 37 + j*176
                line = y + 39 + 42*i
                label(x, line, key, 9)
                label(x, line+16, value, 12, True)
                c.setStrokeColor(HexColor("#c3cbd4"))
                c.line(x, h-line-21, x+165, h-line-21)

    c.setFillColor(HexColor("#fcfaf5"))
    c.rect(0, 0, w, h, stroke=0, fill=1)
    for inset, color in [(15, NAVY), (21, GOLD)]:
        c.setStrokeColor(HexColor(color))
        c.rect(inset, inset, w-2*inset, h-2*inset)
    label(37, 67, "SAMPLE CIVIL REGISTRY", 13)
    label(36, 110, "CERTIFICATE OF LIVE BIRTH", 29, True, NAVY)
    label(37, 136, "Specimen document for system testing", 12)
    label(37, 180, "Registry reference   " + r["osca_id_number"], 12, True)
    born = date.fromisoformat(r["birthdate"])
    section(207, "CHILD", [
        list(zip(["First name","Middle name","Last name"], [r["first_name"],r["middle_name"],r["last_name"]])),
        [("Sex", r["sex"].title()), ("Date of birth", born.strftime("%B %d, %Y")), ("Time of birth", f"{rng.randrange(1,13):02}:{rng.randrange(60):02} {rng.choice(['AM','PM'])}")],
        [("Place of birth", "Family residence"), ("Municipality", "Bulan"), ("Province", "Sorsogon")]])
    for y, title, first, last, job in [(369,"MOTHER",rng.choice(FEMALE),r["middle_name"],rng.choice(["Weaver","Farmer","Shopkeeper"])),
                                       (487,"FATHER",rng.choice(MALE),r["last_name"],rng.choice(["Fisherman","Carpenter","Farmer"]))]:
        section(y, title, [[("First name",first),("Middle name",rng.choice(SURNAMES)),("Family name at birth",last)],
                           [("Citizenship","Filipino"),("Religion","Roman Catholic"),("Occupation",job)]])
    section(609, "MARRIAGE OF PARENTS / REGISTRATION", [[("Date of marriage", shift_year(born,-rng.randint(1,8))-timedelta(days=rng.randint(1,90))),
            ("Place of marriage","Bulan, Sorsogon"),("Date registered",born+timedelta(days=rng.randint(2,21)))]])
    label(37, 744, "SAMPLE  /  FOR TESTING ONLY", 18, True, NAVY)
    label(37, 776, "Fictional civil registry record. No legal validity.", 11)
    c.save()


@lru_cache
def font(size):
    return ImageFont.load_default(size=size)


def card(path, r, side, portrait, rng):
    im = Image.new("RGB", (900, 550), "#edf2f8")
    d = ImageDraw.Draw(im)
    d.rectangle((0,0,900,102), fill=NAVY)
    d.text((30,17), "SAMPLE GOVERNMENT ID  /  " + side.upper(), font=font(35), fill="white")
    d.text((31,66), "Sample Issuing Agency   /   Specimen for system testing", font=font(21), fill="white")

    def field(x, y, title, value, width):
        d.text((x,y),title.upper(),font=font(17),fill="#536379")
        size = 29
        while d.textlength(value,font=font(size)) > width:
            size -= 1
        d.text((x,y+24),value,font=font(size),fill=INK)

    if side == "front":
        im.paste(portrait,(30,145))
        field(290,120,"Specimen ID number",r["osca_id_number"],570)
        field(290,193,"Surname",r["last_name"],570)
        field(290,266,"Given and middle names",r["first_name"]+" "+r["middle_name"],570)
        field(290,339,"Birthdate",r["birthdate"],270)
        field(610,339,"Sex",r["sex"].title(),225)
        field(30,420,"Address",r["address"],835)
    else:
        field(32,125,"Civil status",r["civil_status"].title(),380)
        field(460,125,"Nationality","Filipino",360)
        field(32,205,"Height / weight",f"{rng.randint(148,177)} cm / {rng.randint(47,79)} kg",380)
        field(460,205,"Date issued",str(date.fromisoformat(r["registration_date"])-timedelta(days=120)),360)
        field(32,285,"Place of issue","Bulan, Sorsogon",380)
        field(460,285,"Specimen ID number",r["osca_id_number"],410)
        field(32,385,"Emergency contact",rng.choice(FEMALE)+" "+r["last_name"]+"   /   Family contact",810)
    d.rectangle((0,505,900,550), fill="#f0c559")
    d.text((30,514),"SPECIMEN    /    FICTIONAL IDENTITY    /    FOR TESTING ONLY",font=font(22),fill=NAVY)
    im.save(path)


def main():
    request = json.load(sys.stdin)
    out = Path(sys.argv[1])
    today = date.fromisoformat(request["date"])
    portraits = {}
    for sex in ("male", "female"):
        with Image.open(ASSETS / (sex+".jpg")) as photo:
            portraits[sex] = photo.convert("RGB").resize((225,225), Image.Resampling.LANCZOS)
    records = []
    for place in request["barangays"]:
        b = place["id"]
        for slot in range(15):
            key = f"DEMO-BSC-{b:03}-{slot+1:02}"
            rng = random.Random(key)
            sex = ("male","female")[(b+slot)%2]
            age = (60+(b-1)%20, (80,85,90,95,100)[b%5], (80,85,90,95,100)[(b+2)%5],
                   60+(b*7)%40, 60+(b-1)%46)[slot] if slot < 5 else 60+((b*11+slot*7)%46)
            born = shift_year(today,-age)-timedelta(days=rng.randint(32,320))
            active = slot < 5
            registered = today-timedelta(days=rng.randint(12,30) if active else rng.randint(3,11))
            r = dict(osca_id_number=key,barangay_id=b,first_name=rng.choice(MALE if sex=="male" else FEMALE),
                     middle_name=rng.choice(SURNAMES),sex=sex,birthdate=str(born),place_of_birth="Bulan, Sorsogon",
                     address=f"Purok {rng.randint(1,7)}, {place['barangay_name']}, Bulan, Sorsogon",
                     civil_status=rng.choice(["married","widowed","single","separated"]),registration_date=str(registered),
                     status="active" if active else "pending" if slot < 13 else "inactive")
            r["last_name"] = rng.choice([n for n in SURNAMES if n != r["middle_name"]])
            if 10 <= slot < 13:
                r["review_note"] = ["Confirm residence with the barangay office.","Confirm the household address with the applicant.","Awaiting barangay residency endorsement."][slot-10]
            if slot >= 13:
                r.update(inactive_reason="not_eligible", inactive_remarks=["Residency verification confirmed a move outside Bulan.","A prior registration was confirmed during duplicate review."][slot-13])
            certificate(out / (key+".pdf"), r, rng)
            for side in ("front","back"):
                card(out / (key+"-"+side+".png"),r,side,portraits[sex],rng)
            records.append(r)
    (out / "records.json").write_text(json.dumps(records),encoding="utf-8")


if __name__ == "__main__":
    main()
