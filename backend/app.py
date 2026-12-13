"""Download the official timetable PDF and parse the Class 9G column."""
import json
import re
import sys
import tempfile
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from zoneinfo import ZoneInfo

import pymupdf as fitz
import requests
from bs4 import BeautifulSoup
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

OFFICIAL_PAGE = "https://xn--1274-63d3dhx2g.xn--p1ai/5-11-classes/the-timetable/"
SOURCE_DISPLAY = OFFICIAL_PAGE
CLASS_NAME = "9Г"
OUT = Path(__file__).resolve().parent.parent / "docs" / "schedule.json"
YEKATERINBURG = ZoneInfo("Asia/Yekaterinburg")
MAX_STALE_DAYS = 370
HISTORY_DAYS = 370
MAX_PDF_BYTES = 25 * 1024 * 1024
MAX_PDF_PAGES = 100
MAX_SOURCE_HTML_BYTES = 2 * 1024 * 1024
MAX_REDIRECTS = 5
DRIVE_HOSTS = {"drive.google.com", "drive.usercontent.google.com", "docs.google.com"}
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; School12Schedule/1.0)"}
COL_LEFT_PAD = 3
COL_WIDTH = 58
NUMBER_X = (30, 60)
NUMBER_TOLERANCE = 8.0
MONTHS = {
    "января": 1, "февраля": 2, "марта": 3, "апреля": 4,
    "мая": 5, "июня": 6, "июля": 7, "августа": 8,
    "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12,
}
WEEKDAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"]
WEEKDAY_INDEX = {name.lower(): index for index, name in enumerate(WEEKDAYS)}
BELL_TIMES = {
    "mon_tue_thu": {
        0: ("08:00", "08:30"), 1: ("08:40", "09:20"),
        2: ("09:35", "10:15"), 3: ("10:30", "11:10"),
        4: ("11:25", "12:05"), 5: ("12:15", "12:55"),
        6: ("13:00", "13:40"), 7: ("13:50", "14:30"),
        8: ("14:40", "15:20"), 9: ("15:25", "16:05"),
        10: ("16:10", "16:50"), 11: ("16:55", "17:35"),
        12: ("17:40", "18:20"),
    },
    "wed_fri": {
        1: ("08:00", "08:40"), 2: ("08:50", "09:30"),
        3: ("09:45", "10:25"), 4: ("10:35", "11:15"),
        5: ("11:30", "12:10"), 6: ("12:20", "13:00"),
        7: ("13:05", "13:45"), 8: ("13:55", "14:35"),
        9: ("14:45", "15:25"), 10: ("15:30", "16:10"),
        11: ("16:15", "16:55"), 12: ("17:00", "17:40"),
    },
}
DRIVE_ID_RE = re.compile(r"(?:/file/d/|[?&]id=)([A-Za-z0-9_-]+)")
SESSION = requests.Session()
SESSION.headers.update(HEADERS)
SESSION.mount("https://", HTTPAdapter(max_retries=Retry(
    total=3, backoff_factor=2, status_forcelist=(429, 500, 502, 503, 504))))


def is_drive_url(url):
    """Allow only HTTPS URLs on the exact Google Drive host."""
    try:
        parsed = urlsplit(url)
        return (
            parsed.scheme == "https" and parsed.hostname == "drive.google.com" and
            parsed.username is None and parsed.password is None and
            parsed.port in (None, 443)
        )
    except ValueError:
        return False


def weekday_number(value):
    if isinstance(value, date):
        return value.weekday()
    if isinstance(value, int) and 0 <= value <= 6:
        return value
    if isinstance(value, str):
        return WEEKDAY_INDEX.get(value.lower())
    return None


def validate_schedule_date(schedule_date, weekday, today=None):
    """Reject contradictory or expired PDF dates; derive weekday from a valid date."""
    today = today or datetime.now(YEKATERINBURG).date()
    if schedule_date and weekday:
        expected = WEEKDAYS[schedule_date.weekday()]
        if weekday != expected:
            raise RuntimeError("Дата и день недели в PDF не совпадают.")
    if schedule_date and schedule_date < today:
        raise RuntimeError(
            f"В PDF указана прошедшая дата расписания: {schedule_date.isoformat()}."
        )
    return WEEKDAYS[schedule_date.weekday()] if schedule_date else weekday


def lesson_time(schedule_day, lesson_number):
    weekday = weekday_number(schedule_day)
    if weekday in (5, 6) or weekday is None:
        return None, None
    table = BELL_TIMES["mon_tue_thu"] if weekday in (0, 1, 3) else BELL_TIMES["wed_fri"]
    return table.get(lesson_number, (None, None))


def drive_urls_from_page(url):
    """Extract Google Drive links from the size-limited official HTML page."""
    official_host = urlsplit(OFFICIAL_PAGE).hostname
    current_url = url
    for _ in range(MAX_REDIRECTS + 1):
        parsed = urlsplit(current_url)
        if (parsed.scheme != "https" or parsed.hostname != official_host or
                parsed.username is not None or parsed.password is not None or
                parsed.port not in (None, 443)):
            raise RuntimeError("Страница расписания перенаправила на недоверенный адрес.")
        response = SESSION.get(
            current_url, stream=True, allow_redirects=False, timeout=(10, 30)
        )
        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get("Location")
            response.close()
            if not location:
                raise RuntimeError("Страница расписания вернула redirect без адреса.")
            current_url = urljoin(current_url, location)
            continue
        try:
            response.raise_for_status()
            html = _read_response_limited(response, MAX_SOURCE_HTML_BYTES)
            soup = BeautifulSoup(html, "html.parser")
        finally:
            response.close()
        break
    else:
        raise RuntimeError("Превышено число перенаправлений страницы расписания.")

    def collect(tags):
        found = []
        for tag in tags:
            raw = tag.get("src") or tag.get("data") or tag.get("href")
            if not raw:
                continue
            candidate = urljoin(current_url, raw)
            if is_drive_url(candidate) and DRIVE_ID_RE.search(candidate):
                found.append(candidate)
        return found

    embedded = collect(soup.find_all(["iframe", "embed"]))
    links = collect(soup.find_all("a"))
    return list(dict.fromkeys(embedded + links))


def find_pdf_url():
    candidates = drive_urls_from_page(OFFICIAL_PAGE)
    if not candidates:
        raise RuntimeError("На странице расписания не найдена ссылка на PDF.")
    return candidates[0]


def _drive_get(url, params=None):
    """Perform GET requests with manual redirect validation to prevent SSRF."""
    current_url = url
    current_params = params
    for _ in range(MAX_REDIRECTS + 1):
        parsed = urlsplit(current_url)
        if (parsed.scheme != "https" or parsed.hostname not in DRIVE_HOSTS or
                parsed.username is not None or parsed.password is not None or
                parsed.port not in (None, 443)):
            raise RuntimeError("Google Drive перенаправил на недоверенный адрес.")
        response = SESSION.get(
            current_url, params=current_params, stream=True,
            allow_redirects=False, timeout=(10, 30)
        )
        current_params = None
        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get("Location")
            response.close()
            if not location:
                raise RuntimeError("Google Drive вернул перенаправление без адреса.")
            current_url = urljoin(current_url, location)
            continue
        try:
            response.raise_for_status()
        except Exception:
            response.close()
            raise
        return response
    raise RuntimeError("Превышено допустимое число перенаправлений Google Drive.")


def _read_response_limited(response, limit):
    declared = response.headers.get("Content-Length")
    if declared:
        try:
            if int(declared) > limit:
                raise RuntimeError("Ответ Google Drive превышает допустимый размер.")
        except ValueError:
            raise RuntimeError("Google Drive вернул некорректный Content-Length.")
    chunks, total = [], 0
    for chunk in response.iter_content(chunk_size=64 * 1024):
        if not chunk:
            continue
        total += len(chunk)
        if total > limit:
            raise RuntimeError("Ответ Google Drive превышает допустимый размер.")
        chunks.append(chunk)
    return b"".join(chunks)


def download_pdf(url):
    """Stream the PDF download with a size limit and redirect-chain validation."""
    if not is_drive_url(url):
        raise RuntimeError("Разрешены только HTTPS-ссылки с домена drive.google.com.")
    match = DRIVE_ID_RE.search(url)
    if not match:
        raise RuntimeError("Не удалось извлечь ID PDF из ссылки Google Drive.")

    file_id = match.group(1)
    response = _drive_get("https://drive.google.com/uc", {"export": "download", "id": file_id})
    try:
        content_type = response.headers.get("Content-Type", "").lower()
        limit = MAX_SOURCE_HTML_BYTES if "text/html" in content_type else MAX_PDF_BYTES
        data = _read_response_limited(response, limit)
        if data.startswith(b"%PDF"):
            return data
        if "text/html" not in content_type:
            raise RuntimeError("Google Drive вернул не PDF-файл.")

        soup = BeautifulSoup(data, "html.parser")
        form = soup.find("form", id="download-form")
        if not form:
            raise RuntimeError("Google Drive не предоставил форму подтверждения скачивания.")
        action = urljoin(response.url, form.get("action") or "")
        fields = {
            field.get("name"): field.get("value", "")
            for field in form.find_all("input")
            if field.get("name")
        }
    finally:
        response.close()

    confirmation = _drive_get(action, fields)
    try:
        data = _read_response_limited(confirmation, MAX_PDF_BYTES)
        if not data.startswith(b"%PDF"):
            raise RuntimeError("Google Drive вернул не PDF-файл (неверная сигнатура).")
        return data
    finally:
        confirmation.close()


def parse_schedule(pdf_bytes):
    if len(pdf_bytes) > MAX_PDF_BYTES:
        raise RuntimeError(f"PDF превышает лимит {MAX_PDF_BYTES // (1024 * 1024)} МБ.")
    if not pdf_bytes.startswith(b"%PDF"):
        raise RuntimeError("Полученный файл не имеет сигнатуру PDF.")
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        if len(doc) > MAX_PDF_PAGES:
            raise RuntimeError(f"PDF содержит больше {MAX_PDF_PAGES} страниц.")
        for page in doc:
            words = sorted(page.get_text("words"), key=lambda item: (item[1], item[0]))
            header = next((w for w in words if re.fullmatch(CLASS_NAME, w[4], re.I)), None)
            if not header:
                continue

            page_text = page.get_text("text", sort=True)
            warnings = []
            date_match = re.search(
                r"на\s+(\d{1,2})\s+(" + "|".join(MONTHS) + r")\s+(\d{4})", page_text, re.I)
            schedule_date = None
            if date_match:
                day_number, month_name, year = date_match.groups()
                try:
                    schedule_date = date(int(year), MONTHS[month_name.lower()], int(day_number))
                except ValueError as exc:
                    raise RuntimeError("В PDF указана некорректная дата расписания.") from exc
            else:
                warnings.append("В PDF не указана дата расписания.")

            weekday = next((n for n in WEEKDAYS if re.search(n, page_text, re.I)), None)
            weekday = validate_schedule_date(schedule_date, weekday)
            if schedule_date and not any(
                re.search(name, page_text, re.I) for name in WEEKDAYS
            ):
                warnings.append("День недели определён по дате, указанной в PDF.")

            schedule_day = weekday if weekday else schedule_date
            header_y = header[1]
            col_x0 = header[0] - COL_LEFT_PAD
            col_x1 = header[0] + COL_WIDTH
            in_table = lambda w: header_y + 8 < w[1] < page.rect.height - 8
            lesson_words = [w for w in words if in_table(w) and col_x0 <= w[0] < col_x1]
            number_words = [
                w for w in words
                if in_table(w) and NUMBER_X[0] <= w[0] < NUMBER_X[1]
                and re.fullmatch(r"\d{1,2}", w[4])
            ]

            rows = []
            for word in lesson_words:
                if not rows or abs(rows[-1]["y"] - word[1]) > 2.0:
                    rows.append({"y": word[1], "words": []})
                rows[-1]["words"].append(word)

            by_number = {}
            lesson_positions = []
            gender_annotations = []
            for row in rows:
                row_words = sorted(row["words"], key=lambda w: w[0])
                subject_words, rooms = [], []
                for word in row_words:
                    token = word[4].strip()
                    if re.fullmatch(r"\d{2,4}[А-ЯA-Z]?", token):
                        rooms.append(token)
                    else:
                        subject_words.append(word)

                subject, previous_x1 = "", None
                for word in subject_words:
                    if subject and previous_x1 is not None and word[0] - previous_x1 > 4.0:
                        subject += " "
                    subject += word[4].strip()
                    previous_x1 = word[2]
                subject = re.sub(r"\s+", " ", subject).strip()
                if not subject:
                    continue

                # Gender labels are annotations for the lesson in the same cell,
                # not independent subjects with their own lesson number.
                gender = re.fullmatch(r"(мальч(?:ики)?|дев(?:очки)?)[.]?", subject, re.I)
                if gender:
                    label = "мальч." if gender.group(1).lower().startswith("мальч") else "дев."
                    gender_annotations.append((row["y"], label))
                    continue

                nearest = min(number_words, key=lambda w: abs(w[1] - row["y"]), default=None)
                if not nearest or abs(nearest[1] - row["y"]) > NUMBER_TOLERANCE:
                    raise RuntimeError(f"Для урока «{subject}» не найден номер в таблице.")
                number = int(nearest[4])
                entry = by_number.setdefault(number, {"subjects": [], "rooms": []})
                entry["subjects"].append(subject)
                entry["rooms"].extend(rooms)
                lesson_positions.append((row["y"], entry))

            for annotation_y, label in gender_annotations:
                nearest_lesson = min(
                    lesson_positions, key=lambda item: abs(item[0] - annotation_y), default=None
                )
                if not nearest_lesson or abs(nearest_lesson[0] - annotation_y) > 16.0:
                    raise RuntimeError(f"Для пометки «{label}» не найден предмет урока.")
                entry = nearest_lesson[1]
                entry["subjects"] = [
                    f"{subject} ({label})" if not subject.endswith(f"({label})") else subject
                    for subject in entry["subjects"]
                ]

            if not by_number:
                raise RuntimeError(f"В ежедневном PDF не найдены уроки {CLASS_NAME}.")

            lessons = []
            for number, entry in by_number.items():
                subjects = list(dict.fromkeys(entry["subjects"]))
                rooms = list(dict.fromkeys(entry["rooms"]))
                start_time, end_time = lesson_time(schedule_day, number)
                lessons.append({
                    "number": number, "start": start_time, "end": end_time,
                    "subject": " / ".join(subjects), "room": "/".join(rooms) or None,
                })
            lessons.sort(key=lambda lesson: lesson["number"])
            weekday_index = weekday_number(weekday)
            result = [{
                "date": schedule_date.isoformat() if schedule_date else None,
                "weekday": weekday,
                "isSchoolDay": weekday_index not in (5, 6),
                "warnings": warnings,
                "lessons": lessons,
            }]
            return result

        raise RuntimeError(f"В PDF не найдена страница с расписанием {CLASS_NAME}.")

    finally:
        close = getattr(doc, "close", None)
        if callable(close):
            close()

def fetch_pdf(attempts=3, delay=20):
    """Find and download the PDF with retries; Google Drive may intermittently fail."""
    last_error = None
    for number in range(1, attempts + 1):
        try:
            pdf_url = find_pdf_url()
            print(f"Source PDF: {pdf_url}")
            return download_pdf(pdf_url)
        except Exception as exc:
            last_error = exc
            print(f"Attempt {number}/{attempts} failed: {exc}", file=sys.stderr)
            if number < attempts:
                time.sleep(delay)
    raise last_error


def read_previous():
    try:
        payload = json.loads(OUT.read_text("utf-8")) if OUT.exists() else None
        if isinstance(payload, dict) and isinstance(payload.get("days"), list):
            return payload
    except (OSError, ValueError):
        pass
    return None


def write_json(payload):
    OUT.parent.mkdir(parents=True, exist_ok=True)
    temporary = OUT.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), "utf-8")
    temporary.replace(OUT)


def successful_copy_is_fresh(payload, now):
    if not payload or payload.get("status") not in ("ok", "stale") or not payload.get("days"):
        return False
    try:
        updated = datetime.fromisoformat(payload["updatedAt"])
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=YEKATERINBURG)
        age = now - updated.astimezone(YEKATERINBURG)
        return timedelta(0) <= age <= timedelta(days=MAX_STALE_DAYS)
    except (KeyError, TypeError, ValueError):
        return False


def main():
    old = read_previous()
    now = datetime.now(YEKATERINBURG)
    try:
        schedule = parse_schedule(fetch_pdf())
        if not schedule or any(not item.get("date") for item in schedule):
            raise RuntimeError("В PDF не указана дата расписания. Публикация отменена.")
        warnings = []
        for item in schedule:
            warnings.extend(item.get("warnings", []))
            if item.get("date"):
                validate_schedule_date(date.fromisoformat(item["date"]), item.get("weekday"), now.date())

        # Preserve published days so the calendar can open previous weeks.
        history_start = now.date() - timedelta(days=HISTORY_DAYS)
        history_end = now.date() + timedelta(days=35)
        days_by_date = {}
        if old:
            for previous_day in old.get("days", []):
                raw_date = previous_day.get("date") if isinstance(previous_day, dict) else None
                try:
                    previous_date = date.fromisoformat(raw_date)
                except (TypeError, ValueError):
                    continue
                if history_start <= previous_date <= history_end:
                    days_by_date[raw_date] = previous_day

        undated_days = []
        for item in schedule:
            raw_date = item.get("date")
            try:
                parsed_date = date.fromisoformat(raw_date)
            except (TypeError, ValueError):
                undated_days.append(item)
                continue
            days_by_date[raw_date] = item
        history = [days_by_date[key] for key in sorted(days_by_date)] + undated_days

        payload = {
            "class": CLASS_NAME, "updatedAt": now.isoformat(), "lastAttemptAt": now.isoformat(),
            "source": SOURCE_DISPLAY, "days": history, "status": "ok",
            "warnings": list(dict.fromkeys(warnings)), "message": None,
        }
    except Exception as exc:
        message = f"Не удалось обновить расписание: {exc}"
        print(message, file=sys.stderr)
        if successful_copy_is_fresh(old, now):
            payload = dict(old)
            payload["status"] = "stale"
            payload["lastAttemptAt"] = now.isoformat()
            payload["message"] = "Обновление не удалось. Показано последнее успешно полученное расписание."
            payload["warnings"] = list(dict.fromkeys(
                list(payload.get("warnings") or []) + [payload["message"]]
            ))
        else:
            payload = {
                "class": CLASS_NAME, "updatedAt": None, "lastAttemptAt": now.isoformat(),
                "source": SOURCE_DISPLAY, "days": [], "status": "unavailable",
                "warnings": [], "message": "Расписание недоступно: нет успешной копии за последние 370 дней.",
            }

    # Do not catch write failures: atomic writes preserve the previous JSON file.
    write_json(payload)
    if payload["status"] == "ok":
        print(f"OK: published {CLASS_NAME}; days={len(payload['days'])}; "
              f"lessons={sum(len(d['lessons']) for d in payload['days'])}")
    else:
        print(f"Published fallback state: {payload['status']}", file=sys.stderr)


if __name__ == "__main__":
    main()
