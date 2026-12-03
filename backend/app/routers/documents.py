"""Rider verification documents: upload (rider), review (admin), and authenticated file access."""

from datetime import UTC, date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.config import settings
from app.db import utcnow
from app.models import COMPLIANCE_DOCUMENT_TYPES, DOCUMENT_TYPES, Rider, RiderDocument
from app.realtime import ADMINS, emit
from app.schemas import iso_utc
from app.security import DB, Admin, CurrentRider, CurrentUser
from app.services import documents as docs

router = APIRouter(prefix="/api", tags=["documents"])

RiderUploadDocType = Literal[
    "license",
    "insurance",
    "registration",
    "photo",
    "nid",
    "tax_token",
    "fitness_certificate",
    "enlistment_certificate",
]


class ReviewIn(BaseModel):
    status: Literal["approved", "rejected"]
    note: str = Field(default="", max_length=300)


def _parse_expires_at(raw: str | None) -> datetime | None:
    if raw is None or not raw.strip():
        return None
    text = raw.strip()
    try:
        if len(text) == 10:
            d = date.fromisoformat(text)
            return datetime(d.year, d.month, d.day, 12, 0, 0)
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(UTC).replace(tzinfo=None)
        return parsed
    except ValueError as exc:
        raise HTTPException(422, "Enter a valid expiry date in YYYY-MM-DD format") from exc


def doc_out(d: RiderDocument) -> dict:
    expiry_status, days_left = docs.expiry_info(d.expires_at)
    return {
        "id": d.id,
        "doc_type": d.doc_type,
        "label": docs.DOC_LABEL.get(d.doc_type, d.doc_type),
        "original_name": d.original_name,
        "content_type": d.content_type,
        "size_bytes": d.size_bytes,
        "status": d.status,
        "review_note": d.review_note,
        "expires_at": iso_utc(d.expires_at),
        "expiry_status": expiry_status,
        "days_until_expiry": days_left,
        "uploaded_at": iso_utc(d.uploaded_at),
        "reviewed_at": iso_utc(d.reviewed_at),
    }


def documents_overview(db: DB, rider: Rider) -> dict:
    latest = docs.latest_by_type(db, rider.id)
    ready, missing = docs.verification_ready(db, rider)
    required_slots = [
        {
            "doc_type": t,
            "label": docs.DOC_LABEL[t],
            "supports_expiry": t in docs.EXPIRY_TRACKED_TYPES,
            "document": doc_out(latest[t]) if t in latest else None,
        }
        for t in DOCUMENT_TYPES
    ]
    fitness_needed = docs.fitness_applicable(rider)
    compliance_slots = [
        {
            "doc_type": t,
            "label": docs.DOC_LABEL[t],
            "applicable": True if t != "fitness_certificate" else fitness_needed,
            "applicable_note": None if (t != "fitness_certificate" or fitness_needed) else "Not required for motorcycles",
            "supports_expiry": t in docs.EXPIRY_TRACKED_TYPES,
            "document": doc_out(latest[t]) if t in latest else None,
        }
        for t in COMPLIANCE_DOCUMENT_TYPES
    ]
    all_docs = [slot["document"] for slot in (*required_slots, *compliance_slots) if slot["document"] is not None]
    return {
        "required": required_slots,
        "compliance": compliance_slots,
        "ready": ready,
        "missing": missing,
        "expired_count": sum(1 for d in all_docs if d["expiry_status"] == "expired"),
        "expiring_soon_count": sum(1 for d in all_docs if d["expiry_status"] == "expiring_soon"),
    }


@router.get("/rider/documents")
def my_documents(db: DB, rider: CurrentRider):
    return documents_overview(db, rider)


@router.post("/rider/documents", status_code=status.HTTP_201_CREATED)
def upload_document(
    db: DB,
    rider: CurrentRider,
    doc_type: Annotated[RiderUploadDocType, Form()],
    file: Annotated[UploadFile, File()],
    use_as_profile_photo: Annotated[bool, Form()] = False,
    expires_at: Annotated[str | None, Form()] = None,
):
    parsed_expiry = _parse_expires_at(expires_at)
    limit = int(settings.max_upload_mb * 1024 * 1024)
    data = file.file.read(limit + 1)
    stored = docs.store_bytes(data, file.content_type or "")

    # Replace earlier versions (including approved ones on renewal); remove old files only after commit succeeds.
    old_docs = db.scalars(
        select(RiderDocument).where(
            RiderDocument.rider_id == rider.id,
            RiderDocument.doc_type == doc_type,
            RiderDocument.vehicle_change_id.is_(None),
        )
    ).all()
    old_names = [old.stored_name for old in old_docs]
    for old in old_docs:
        if rider.profile.avatar_doc_id == old.id:
            rider.profile.avatar_doc_id = None
        db.delete(old)

    doc = RiderDocument(
        rider_id=rider.id,
        doc_type=doc_type,
        stored_name=stored,
        original_name=(file.filename or doc_type)[:200],
        content_type=file.content_type,
        size_bytes=len(data),
        expires_at=parsed_expiry,
    )
    db.add(doc)
    try:
        db.flush()
        if doc_type == "photo" and use_as_profile_photo:
            rider.profile.avatar_doc_id = doc.id
            emit(db, rider.profile_id, "profile.updated")
        emit(db, ADMINS, "riders.changed")
        db.commit()
    except Exception:
        db.rollback()
        (docs.upload_root() / stored).unlink(missing_ok=True)
        raise
    for name in old_names:
        if name != stored:
            try:
                (docs.upload_root() / name).unlink(missing_ok=True)
            except OSError:
                pass
    return doc_out(doc)


@router.get("/documents/{doc_id}/file")
def document_file(doc_id: str, db: DB, user: CurrentUser):
    doc = db.get(RiderDocument, doc_id)
    rider = db.get(Rider, doc.rider_id) if doc else None
    allowed = doc and (user.role == "admin" or (rider and rider.profile_id == user.id))
    if not allowed:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    path = docs.path_for(doc)
    if not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File missing from storage")
    return FileResponse(path, media_type=doc.content_type, headers={"Cache-Control": "private, no-store"})


@router.get("/admin/riders/{rider_id}/documents")
def rider_documents(rider_id: str, db: DB, admin: Admin):
    rider = db.get(Rider, rider_id)
    if rider is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Rider not found")
    return documents_overview(db, rider)


@router.post("/admin/documents/{doc_id}/review")
def review_document(doc_id: str, body: ReviewIn, db: DB, admin: Admin):
    doc = db.get(RiderDocument, doc_id)
    if doc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    if body.status == "rejected" and not body.note.strip():
        raise HTTPException(422, "Tell the rider why the document was rejected")
    doc.status = body.status
    doc.review_note = body.note.strip() or None
    doc.reviewed_by = admin.id
    doc.reviewed_at = utcnow()
    rider = db.get(Rider, doc.rider_id)
    label = docs.DOC_LABEL.get(doc.doc_type, doc.doc_type)
    notify = (f"{label} approved", "One step closer to driving.") if body.status == "approved" else (f"{label} rejected", doc.review_note or "")
    emit(db, rider.profile_id, "profile.updated", notify=notify)
    emit(db, ADMINS, "riders.changed")
    db.commit()
    return doc_out(doc)
