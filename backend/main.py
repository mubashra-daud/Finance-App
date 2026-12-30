from __future__ import annotations

import csv
import io
import os
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import date as DateType, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import List, Literal, Optional

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy import func, or_, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import models
from .categorization import KEYWORD_CATEGORIES, categorize_description
from .db import engine, get_db
from .security import (
    DUMMY_PASSWORD_HASH,
    SlidingWindowRateLimiter,
    TokenError,
    create_access_token,
    decode_access_token,
    get_jwt_secret,
    hash_password,
    validate_password_strength,
    verify_password,
)

TWO_DP = Decimal("0.01")
MAX_AMOUNT = Decimal("1000000000.00")
MAX_CSV_IMPORT_BYTES = 512_000
MAX_CSV_IMPORT_ROWS = 500


def _quantize(value: Decimal | float | int | None) -> Decimal:
    if value is None:
        return Decimal("0.00")
    return Decimal(str(value)).quantize(TWO_DP, rounding=ROUND_HALF_UP)


def _parse_cors_origins() -> List[str]:
    raw = os.environ.get("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
    origins = [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]
    # Never allow wildcard when credentials are enabled.
    return [origin for origin in origins if origin != "*"] or ["http://localhost:3000"]


def _sanitize_csv_cell(value: Optional[str]) -> str:
    """Neutralize spreadsheet formula injection (CSV/Excel DDE) in exported text cells."""
    if value is None:
        return ""
    text_val = str(value)
    if text_val and text_val[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text_val
    return text_val


def _period_start_date(
    period: Literal["7d", "30d", "90d", "month", "all"], today: DateType
) -> Optional[DateType]:
    if period == "7d":
        return today - timedelta(days=6)
    if period == "30d":
        return today - timedelta(days=29)
    if period == "90d":
        return today - timedelta(days=89)
    if period == "month":
        return today.replace(day=1)
    return None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Fail fast in production if JWT_SECRET is missing or weak.
    get_jwt_secret()
    models.Base.metadata.create_all(bind=engine)
    yield


app = FastAPI(
    title="Finance App API",
    description="Personal finance and budgeting API with strict per-user isolation.",
    version="1.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_parse_cors_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response: Response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.path.startswith(("/api/", "/auth/")):
        response.headers["Cache-Control"] = "no-store"
    return response


oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")
auth_rate_limiter = SlidingWindowRateLimiter(max_requests=20, window_seconds=60)


def _enforce_auth_rate_limit(request: Request) -> None:
    client_ip = request.client.host if request.client else "unknown"
    if not auth_rate_limiter.is_allowed(f"auth:{client_ip}"):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many authentication attempts. Please try again shortly.",
        )


# --- Schemas ---


class TransactionIn(BaseModel):
    date: DateType = Field(..., description="ISO date, e.g. 2026-04-24")
    description: str = Field(..., min_length=1, max_length=200)
    amount: Decimal = Field(..., gt=Decimal("0"), le=MAX_AMOUNT)
    category: Optional[str] = Field(None, max_length=100)
    txn_type: Optional[Literal["income", "expense"]] = Field(
        None, description="income or expense; defaults based on category"
    )
    merchant: Optional[str] = Field(None, max_length=100)

    @field_validator("description")
    @classmethod
    def strip_description(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Description cannot be blank.")
        return cleaned

    @field_validator("category", "merchant")
    @classmethod
    def strip_optional_text(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None

    @field_validator("amount")
    @classmethod
    def normalize_amount(cls, v: Decimal) -> Decimal:
        if not v.is_finite():
            raise ValueError("Amount must be a finite number.")
        return v.quantize(TWO_DP, rounding=ROUND_HALF_UP)


class TransactionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    date: str
    description: str
    amount: float
    category: Optional[str] = None
    txn_type: Literal["income", "expense"]
    merchant: Optional[str] = None

    @field_validator("amount", mode="before")
    @classmethod
    def decimal_to_float(cls, v):
        return float(_quantize(v))


class CsvImportIn(BaseModel):
    csv_text: str = Field(..., min_length=1, max_length=MAX_CSV_IMPORT_BYTES)


class CsvImportResult(BaseModel):
    imported: int
    skipped: int
    errors: List[str]


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: EmailStr) -> str:
        return str(v).strip().lower()

    @field_validator("password")
    @classmethod
    def check_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v


class ChangePasswordIn(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def check_new_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v


class CategoryRuleIn(BaseModel):
    keyword: str = Field(..., min_length=1, max_length=100)
    category: str = Field(..., min_length=1, max_length=100)

    @field_validator("keyword", "category")
    @classmethod
    def clean_rule_field(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank.")
        return cleaned


class CategoryRuleOut(BaseModel):
    id: int
    keyword: str
    category: str
    scope: Literal["mine", "global"]


class ApplyRulesIn(BaseModel):
    only_uncategorized: bool = True


class BudgetIn(BaseModel):
    category: str = Field(..., min_length=1, max_length=100)
    monthly_limit: Decimal = Field(..., gt=Decimal("0"), le=MAX_AMOUNT)

    @field_validator("category")
    @classmethod
    def clean_category(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Category cannot be blank.")
        return cleaned

    @field_validator("monthly_limit")
    @classmethod
    def quantize_limit(cls, v: Decimal) -> Decimal:
        if not v.is_finite():
            raise ValueError("Monthly limit must be a finite number.")
        return v.quantize(TWO_DP, rounding=ROUND_HALF_UP)


class BudgetOut(BaseModel):
    id: int
    category: str
    monthly_limit: float
    spent_30d: float
    percent_used: float


class GoalIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    target_amount: Decimal = Field(..., gt=Decimal("0"), le=MAX_AMOUNT)
    current_amount: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"), le=MAX_AMOUNT)
    target_date: Optional[DateType] = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Goal name cannot be blank.")
        return cleaned

    @field_validator("target_amount", "current_amount")
    @classmethod
    def quantize_goal_amount(cls, v: Decimal) -> Decimal:
        if not v.is_finite():
            raise ValueError("Amount must be a finite number.")
        return v.quantize(TWO_DP, rounding=ROUND_HALF_UP)


class GoalContributeIn(BaseModel):
    amount: Decimal = Field(..., gt=Decimal("0"), le=MAX_AMOUNT)

    @field_validator("amount")
    @classmethod
    def quantize_contrib(cls, v: Decimal) -> Decimal:
        if not v.is_finite():
            raise ValueError("Contribution must be finite.")
        return v.quantize(TWO_DP, rounding=ROUND_HALF_UP)


class GoalOut(BaseModel):
    id: int
    name: str
    target_amount: float
    current_amount: float
    target_date: Optional[str] = None
    percent_complete: float


class DashboardCategory(BaseModel):
    name: str
    total: float


class CashflowPoint(BaseModel):
    date: str
    income: float
    expense: float
    net: float


class MonthlyPoint(BaseModel):
    month: str
    income: float
    expense: float
    net: float


class DashboardResponse(BaseModel):
    period: Literal["7d", "30d", "90d", "month", "all"]
    balance: float
    total_income: float
    total_expense: float
    monthly_burn_pred: float
    savings_rate: Optional[float] = None
    runway_months: Optional[float] = None
    recent: List[TransactionOut]
    categories: List[DashboardCategory]
    cashflow: List[CashflowPoint]
    monthly_comparison: List[MonthlyPoint]
    budgets: List[BudgetOut]
    goals: List[GoalOut]


# --- Helpers ---


def get_user_by_email(db: Session, email: str) -> Optional[models.User]:
    normalized = email.strip().lower()
    return db.query(models.User).filter(models.User.email == normalized).first()


def _get_ordered_rules(db: Session, user_id: int) -> List[tuple[str, str]]:
    rules = (
        db.query(models.CategoryRule)
        .filter(
            or_(
                models.CategoryRule.user_id == user_id,
                models.CategoryRule.user_id.is_(None),
            )
        )
        .order_by(models.CategoryRule.user_id.desc(), models.CategoryRule.id.desc())
        .all()
    )
    return [(r.keyword, r.category) for r in rules]


def categorize(
    description: str, db: Session, user_id: int, fallback: str = "Uncategorized"
) -> str:
    """Apply user-specific rules first, then global rules, then built-in keywords."""
    ordered_rules = _get_ordered_rules(db, user_id)
    return categorize_description(description, custom_rules=ordered_rules, fallback=fallback)


def get_current_user(
    token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)
) -> models.User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = decode_access_token(token)
        user_id = int(payload["sub"])
    except (TokenError, KeyError, ValueError, TypeError):
        raise credentials_exception

    user = db.query(models.User).filter(models.User.id == user_id).first()
    if user is None:
        raise credentials_exception
    return user


def predict_monthly_burn(
    transactions: List[models.Transaction], today: Optional[DateType] = None
) -> float:
    """Estimate 30-day rolling monthly burn from historical expenses."""
    ref_today = today or datetime.now(timezone.utc).date()
    cutoff = ref_today - timedelta(days=29)
    # When using live UTC date, allow +1 day so users in UTC+1..UTC+14 see today's transactions.
    upper_bound = ref_today if today is not None else ref_today + timedelta(days=1)

    total_expense = Decimal("0.00")
    earliest_date: Optional[DateType] = None

    for tx in transactions:
        if tx.txn_type != "expense":
            continue
        try:
            tx_date = DateType.fromisoformat(tx.date)
        except ValueError:
            continue
        if cutoff <= tx_date <= upper_bound:
            total_expense += _quantize(tx.amount)
            if earliest_date is None or tx_date < earliest_date:
                earliest_date = tx_date

    if earliest_date is None or total_expense <= Decimal("0.00"):
        return 0.0

    span_days = max(1, min(30, (max(ref_today, earliest_date) - earliest_date).days + 1))
    if span_days < 7:
        return float(_quantize(total_expense))

    projected = (total_expense / Decimal(span_days)) * Decimal(30)
    return float(_quantize(projected))


def _goal_to_out(goal: models.SavingsGoal) -> GoalOut:
    target = _quantize(goal.target_amount)
    current = _quantize(goal.current_amount)
    pct = float(_quantize((current / target) * Decimal(100))) if target > 0 else 0.0
    return GoalOut(
        id=goal.id,
        name=goal.name,
        target_amount=float(target),
        current_amount=float(current),
        target_date=goal.target_date,
        percent_complete=pct,
    )


# --- Routes ---


@app.get("/health")
def health_check(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable",
        )
    return {"status": "ok", "app": "Finance App"}


@app.post("/api/demo/seed", status_code=status.HTTP_201_CREATED)
def seed_demo_data(
    user: models.User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """Populate a curated 3-month sample dataset strictly into the authenticated user's account."""
    existing_count = (
        db.query(func.count(models.Transaction.id))
        .filter(models.Transaction.user_id == user.id)
        .scalar()
        or 0
    )
    if existing_count >= 200:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Account already has 200 or more transactions.",
        )

    today = datetime.now(timezone.utc).date()

    def _d(days_ago: int) -> str:
        return (today - timedelta(days=days_ago)).isoformat()

    sample_txs = [
        (_d(65), "Monthly Salary", Decimal("4200.00"), "Income", "income", "Acme Corp"),
        (_d(62), "Apartment Rent", Decimal("1450.00"), "Housing", "expense", "Oakwood Properties"),
        (_d(55), "Supermarket Groceries", Decimal("210.40"), "Food", "expense", "Fresh Market"),
        (_d(35), "Monthly Salary", Decimal("4350.00"), "Income", "income", "Acme Corp"),
        (_d(32), "Apartment Rent", Decimal("1450.00"), "Housing", "expense", "Oakwood Properties"),
        (_d(24), "Electric & Internet Utility", Decimal("138.50"), "Utilities", "expense", "City Power"),
        (_d(14), "Monthly Salary", Decimal("4500.00"), "Income", "income", "Acme Corp"),
        (_d(10), "Apartment Rent", Decimal("1450.00"), "Housing", "expense", "Oakwood Properties"),
        (_d(6), "Trader Joes Weekly Groceries", Decimal("168.75"), "Groceries", "expense", "Trader Joes"),
        (_d(3), "Uber Airport Ride", Decimal("42.80"), "Transport", "expense", "Uber"),
        (_d(2), "Netflix Subscription", Decimal("15.99"), "Entertainment", "expense", "Netflix"),
        (_d(1), "Coffee at Blue Bottle", Decimal("6.50"), "Food", "expense", "Blue Bottle"),
    ]
    for dt_iso, desc, amt, cat, ttype, merch in sample_txs:
        db.add(
            models.Transaction(
                date=dt_iso,
                description=desc,
                amount=amt,
                category=cat,
                txn_type=ttype,
                merchant=merch,
                user_id=user.id,
            )
        )

    budgets_added = 0
    for cat, limit_amt in [
        ("Food", Decimal("400.00")),
        ("Housing", Decimal("1500.00")),
        ("Transport", Decimal("150.00")),
    ]:
        exists = (
            db.query(models.Budget)
            .filter(
                models.Budget.user_id == user.id,
                func.lower(models.Budget.category) == cat.lower(),
            )
            .first()
        )
        if not exists:
            db.add(models.Budget(category=cat, monthly_limit=limit_amt, user_id=user.id))
            budgets_added += 1

    rules_added = 0
    for kw, cat in [("trader joes", "Groceries"), ("blue bottle", "Food")]:
        exists = (
            db.query(models.CategoryRule)
            .filter(
                models.CategoryRule.user_id == user.id,
                func.lower(models.CategoryRule.keyword) == kw,
            )
            .first()
        )
        if not exists:
            db.add(models.CategoryRule(keyword=kw, category=cat, user_id=user.id))
            rules_added += 1

    goals_added = 0
    existing_goals = {
        g.name.lower()
        for g in db.query(models.SavingsGoal)
        .filter(models.SavingsGoal.user_id == user.id)
        .all()
    }
    for name, target, current, target_dt in [
        ("Emergency Fund", Decimal("10000.00"), Decimal("4250.00"), (today + timedelta(days=180)).isoformat()),
        ("New Laptop", Decimal("1800.00"), Decimal("1150.00"), (today + timedelta(days=90)).isoformat()),
    ]:
        if name.lower() not in existing_goals:
            db.add(
                models.SavingsGoal(
                    name=name,
                    target_amount=target,
                    current_amount=current,
                    target_date=target_dt,
                    user_id=user.id,
                )
            )
            goals_added += 1

    db.commit()
    return {
        "transactions_added": len(sample_txs),
        "budgets_added": budgets_added,
        "rules_added": rules_added,
        "goals_added": goals_added,
    }


@app.post("/auth/register", response_model=Token, status_code=status.HTTP_201_CREATED)
def register(
    payload: RegisterIn,
    request: Request,
    db: Session = Depends(get_db),
):
    _enforce_auth_rate_limit(request)
    existing = get_user_by_email(db, payload.email)
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )
    user = models.User(
        email=payload.email,
        hashed_password=hash_password(payload.password),
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )
    db.refresh(user)
    token = create_access_token(user.id)
    return Token(access_token=token)


@app.post("/auth/login", response_model=Token)
def login(
    request: Request,
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
):
    _enforce_auth_rate_limit(request)
    user = get_user_by_email(db, form_data.username)
    if not user:
        verify_password(form_data.password, DUMMY_PASSWORD_HASH)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = create_access_token(user.id)
    return Token(access_token=token)


@app.get("/auth/me", response_model=UserOut)
def get_me(user: models.User = Depends(get_current_user)):
    return user


@app.post("/auth/change-password")
def change_password(
    payload: ChangePasswordIn,
    request: Request,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _enforce_auth_rate_limit(request)
    if not verify_password(payload.current_password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )
    user.hashed_password = hash_password(payload.new_password)
    db.commit()
    return {"status": "password_updated"}


@app.post(
    "/api/category-rules",
    response_model=CategoryRuleOut,
    status_code=status.HTTP_201_CREATED,
)
def create_rule(
    payload: CategoryRuleIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    normalized_keyword = payload.keyword.lower()
    existing = (
        db.query(models.CategoryRule)
        .filter(
            models.CategoryRule.user_id == user.id,
            func.lower(models.CategoryRule.keyword) == normalized_keyword,
        )
        .first()
    )
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A rule for this keyword already exists",
        )

    rule = models.CategoryRule(
        keyword=normalized_keyword, category=payload.category, user_id=user.id
    )
    db.add(rule)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A rule for this keyword already exists",
        )
    db.refresh(rule)
    return CategoryRuleOut(
        id=rule.id, keyword=rule.keyword, category=rule.category, scope="mine"
    )


@app.get("/api/category-rules", response_model=List[CategoryRuleOut])
def list_rules(
    user: models.User = Depends(get_current_user), db: Session = Depends(get_db)
):
    rows = (
        db.query(models.CategoryRule)
        .filter(
            or_(
                models.CategoryRule.user_id == user.id,
                models.CategoryRule.user_id.is_(None),
            )
        )
        .order_by(models.CategoryRule.user_id.desc(), models.CategoryRule.created_at.desc())
        .all()
    )
    return [
        CategoryRuleOut(
            id=r.id,
            keyword=r.keyword,
            category=r.category,
            scope="mine" if r.user_id == user.id else "global",
        )
        for r in rows
    ]


@app.post("/api/category-rules/apply")
def apply_rules_retroactively(
    payload: ApplyRulesIn = ApplyRulesIn(),
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ordered_rules = _get_ordered_rules(db, user.id)
    query = db.query(models.Transaction).filter(models.Transaction.user_id == user.id)
    if payload.only_uncategorized:
        query = query.filter(
            or_(
                models.Transaction.category.is_(None),
                models.Transaction.category == "",
                models.Transaction.category == "Uncategorized",
            )
        )
    txs = query.all()
    updated = 0
    for tx in txs:
        new_cat = categorize_description(
            tx.description, custom_rules=ordered_rules, fallback="Uncategorized"
        )
        if new_cat != (tx.category or "Uncategorized"):
            tx.category = new_cat
            updated += 1
    if updated > 0:
        db.commit()
    return {"updated": updated}


@app.delete("/api/category-rules/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rule(
    rule_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rule = (
        db.query(models.CategoryRule)
        .filter(
            models.CategoryRule.id == rule_id,
            models.CategoryRule.user_id == user.id,
        )
        .first()
    )
    if not rule:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rule not found")
    db.delete(rule)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.post(
    "/api/budgets",
    response_model=BudgetOut,
    status_code=status.HTTP_201_CREATED,
)
def upsert_budget(
    payload: BudgetIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    budget = (
        db.query(models.Budget)
        .filter(
            models.Budget.user_id == user.id,
            func.lower(models.Budget.category) == payload.category.lower(),
        )
        .first()
    )
    if budget:
        budget.category = payload.category
        budget.monthly_limit = payload.monthly_limit
    else:
        budget = models.Budget(
            category=payload.category,
            monthly_limit=payload.monthly_limit,
            user_id=user.id,
        )
        db.add(budget)
    db.commit()
    db.refresh(budget)

    spent = _category_spend_30d(db, user.id, budget.category)
    limit_dec = _quantize(budget.monthly_limit)
    pct = float(_quantize((spent / limit_dec) * Decimal(100))) if limit_dec > 0 else 0.0
    return BudgetOut(
        id=budget.id,
        category=budget.category,
        monthly_limit=float(limit_dec),
        spent_30d=float(spent),
        percent_used=pct,
    )


@app.get("/api/budgets", response_model=List[BudgetOut])
def list_budgets(
    user: models.User = Depends(get_current_user), db: Session = Depends(get_db)
):
    return _build_budgets_summary(db, user.id)


@app.delete("/api/budgets/{budget_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_budget(
    budget_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    budget = (
        db.query(models.Budget)
        .filter(models.Budget.id == budget_id, models.Budget.user_id == user.id)
        .first()
    )
    if not budget:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Budget not found")
    db.delete(budget)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/api/goals", response_model=List[GoalOut])
def list_goals(
    user: models.User = Depends(get_current_user), db: Session = Depends(get_db)
):
    rows = (
        db.query(models.SavingsGoal)
        .filter(models.SavingsGoal.user_id == user.id)
        .order_by(models.SavingsGoal.created_at.desc(), models.SavingsGoal.id.desc())
        .all()
    )
    return [_goal_to_out(g) for g in rows]


@app.post("/api/goals", response_model=GoalOut, status_code=status.HTTP_201_CREATED)
def create_goal(
    payload: GoalIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    goal = models.SavingsGoal(
        name=payload.name,
        target_amount=payload.target_amount,
        current_amount=payload.current_amount,
        target_date=payload.target_date.isoformat() if payload.target_date else None,
        user_id=user.id,
    )
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return _goal_to_out(goal)


@app.post("/api/goals/{goal_id}/contribute", response_model=GoalOut)
def contribute_goal(
    goal_id: int,
    payload: GoalContributeIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    goal = (
        db.query(models.SavingsGoal)
        .filter(models.SavingsGoal.id == goal_id, models.SavingsGoal.user_id == user.id)
        .first()
    )
    if not goal:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found")
    new_total = _quantize(_quantize(goal.current_amount) + payload.amount)
    if new_total > MAX_AMOUNT:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Goal balance exceeds maximum limit",
        )
    goal.current_amount = new_total
    db.commit()
    db.refresh(goal)
    return _goal_to_out(goal)


@app.delete("/api/goals/{goal_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_goal(
    goal_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    goal = (
        db.query(models.SavingsGoal)
        .filter(models.SavingsGoal.id == goal_id, models.SavingsGoal.user_id == user.id)
        .first()
    )
    if not goal:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found")
    db.delete(goal)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _category_spend_30d(db: Session, user_id: int, category: str) -> Decimal:
    today = datetime.now(timezone.utc).date()
    cutoff = (today - timedelta(days=29)).isoformat()
    upper_iso = (today + timedelta(days=1)).isoformat()
    total = (
        db.query(func.sum(models.Transaction.amount))
        .filter(
            models.Transaction.user_id == user_id,
            models.Transaction.txn_type == "expense",
            func.lower(models.Transaction.category) == category.lower(),
            models.Transaction.date >= cutoff,
            models.Transaction.date <= upper_iso,
        )
        .scalar()
    )
    return _quantize(total)


def _build_budgets_summary(db: Session, user_id: int) -> List[BudgetOut]:
    today = datetime.now(timezone.utc).date()
    cutoff = (today - timedelta(days=29)).isoformat()
    upper_iso = (today + timedelta(days=1)).isoformat()

    budgets = (
        db.query(models.Budget)
        .filter(models.Budget.user_id == user_id)
        .order_by(models.Budget.category.asc())
        .all()
    )
    if not budgets:
        return []

    spend_rows = (
        db.query(
            func.lower(models.Transaction.category),
            func.sum(models.Transaction.amount),
        )
        .filter(
            models.Transaction.user_id == user_id,
            models.Transaction.txn_type == "expense",
            models.Transaction.date >= cutoff,
            models.Transaction.date <= upper_iso,
        )
        .group_by(func.lower(models.Transaction.category))
        .all()
    )
    spend_by_cat = {
        (cat or "uncategorized"): _quantize(total) for cat, total in spend_rows
    }

    results: List[BudgetOut] = []
    for b in budgets:
        spent = spend_by_cat.get(b.category.lower(), Decimal("0.00"))
        limit_dec = _quantize(b.monthly_limit)
        pct = (
            float(_quantize((spent / limit_dec) * Decimal(100)))
            if limit_dec > 0
            else 0.0
        )
        results.append(
            BudgetOut(
                id=b.id,
                category=b.category,
                monthly_limit=float(limit_dec),
                spent_30d=float(spent),
                percent_used=pct,
            )
        )
    return results


@app.post(
    "/api/transactions",
    response_model=TransactionOut,
    status_code=status.HTTP_201_CREATED,
)
def ingest_transaction(
    payload: TransactionIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    category = payload.category or categorize(payload.description, db=db, user_id=user.id)
    txn_type = payload.txn_type or (
        "income" if category.lower() == "income" else "expense"
    )
    tx = models.Transaction(
        date=payload.date.isoformat(),
        description=payload.description,
        amount=payload.amount,
        category=category,
        txn_type=txn_type,
        merchant=payload.merchant,
        user_id=user.id,
    )
    db.add(tx)
    db.commit()
    db.refresh(tx)
    return tx


@app.post(
    "/api/transactions/import",
    response_model=CsvImportResult,
    status_code=status.HTTP_201_CREATED,
)
def import_transactions_csv(
    payload: CsvImportIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ordered_rules = _get_ordered_rules(db, user.id)
    reader = csv.DictReader(io.StringIO(payload.csv_text.lstrip("\ufeff")))
    if not reader.fieldnames:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="CSV must include a header row (date, description, amount).",
        )

    imported = 0
    skipped = 0
    errors: List[str] = []
    new_rows: List[models.Transaction] = []

    for row_idx, raw_row in enumerate(reader, start=2):
        if row_idx - 1 > MAX_CSV_IMPORT_ROWS:
            errors.append(f"Row limit exceeded (maximum {MAX_CSV_IMPORT_ROWS} rows per import).")
            break

        norm = {
            (k or "").strip().lower(): (v or "").strip()
            for k, v in raw_row.items()
            if k is not None
        }
        date_str = norm.get("date") or norm.get("posted_date") or norm.get("transaction_date") or ""
        desc = (
            norm.get("description")
            or norm.get("memo")
            or norm.get("name")
            or norm.get("payee")
            or ""
        )
        amt_str = (norm.get("amount") or "").replace("$", "").replace(",", "").strip()
        merchant = (norm.get("merchant") or "")[:100] or None
        raw_category = (norm.get("category") or "")[:100]
        raw_type = (norm.get("type") or norm.get("txn_type") or "").lower()

        if not date_str or not desc or not amt_str:
            skipped += 1
            if len(errors) < 10:
                errors.append(f"Row {row_idx}: missing required date, description, or amount.")
            continue

        try:
            parsed_date = DateType.fromisoformat(date_str[:10])
        except ValueError:
            skipped += 1
            if len(errors) < 10:
                errors.append(f"Row {row_idx}: invalid date '{date_str}' (expected YYYY-MM-DD).")
            continue

        try:
            parsed_amt = Decimal(amt_str)
            if not parsed_amt.is_finite() or parsed_amt == 0:
                raise InvalidOperation("zero or non-finite")
        except InvalidOperation:
            skipped += 1
            if len(errors) < 10:
                errors.append(f"Row {row_idx}: invalid amount '{amt_str}'.")
            continue

        inferred_type: Optional[Literal["income", "expense"]] = None
        if raw_type in ("income", "credit"):
            inferred_type = "income"
        elif raw_type in ("expense", "debit"):
            inferred_type = "expense"
        elif parsed_amt < 0:
            inferred_type = "expense"

        abs_amt = _quantize(abs(parsed_amt))
        if abs_amt <= 0 or abs_amt > MAX_AMOUNT:
            skipped += 1
            continue

        # Strip leading single-quote formula escape if re-importing a Finance App CSV export.
        clean_desc = desc[1:] if len(desc) > 1 and desc[0] == "'" and desc[1] in "=+-@" else desc
        clean_desc = clean_desc[:200]
        category = raw_category or categorize_description(
            clean_desc, custom_rules=ordered_rules, fallback="Uncategorized"
        )
        txn_type: Literal["income", "expense"] = inferred_type or (
            "income" if category.lower() == "income" else "expense"
        )

        new_rows.append(
            models.Transaction(
                date=parsed_date.isoformat(),
                description=clean_desc,
                amount=abs_amt,
                category=category,
                txn_type=txn_type,
                merchant=merchant,
                user_id=user.id,
            )
        )
        imported += 1

    if new_rows:
        db.add_all(new_rows)
        db.commit()

    return CsvImportResult(imported=imported, skipped=skipped, errors=errors)


@app.get("/api/transactions", response_model=List[TransactionOut])
def list_transactions(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    search: Optional[str] = Query(default=None, max_length=100),
    category: Optional[str] = Query(default=None, max_length=100),
    txn_type: Optional[Literal["income", "expense"]] = Query(default=None),
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    query = db.query(models.Transaction).filter(models.Transaction.user_id == user.id)
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        query = query.filter(
            or_(
                models.Transaction.description.ilike(pattern),
                models.Transaction.merchant.ilike(pattern),
                models.Transaction.category.ilike(pattern),
            )
        )
    if category and category.strip():
        query = query.filter(
            func.lower(models.Transaction.category) == category.strip().lower()
        )
    if txn_type:
        query = query.filter(models.Transaction.txn_type == txn_type)

    rows = (
        query.order_by(models.Transaction.date.desc(), models.Transaction.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return rows


@app.get("/api/transactions/export")
def export_transactions_csv(
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(models.Transaction)
        .filter(models.Transaction.user_id == user.id)
        .order_by(models.Transaction.date.desc(), models.Transaction.id.desc())
        .all()
    )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["date", "description", "merchant", "type", "category", "amount"])
    for r in rows:
        writer.writerow(
            [
                _sanitize_csv_cell(r.date),
                _sanitize_csv_cell(r.description),
                _sanitize_csv_cell(r.merchant or ""),
                _sanitize_csv_cell(r.txn_type),
                _sanitize_csv_cell(r.category or "Uncategorized"),
                f"{_quantize(r.amount):.2f}",
            ]
        )

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="finance-app-transactions.csv"'
        },
    )


@app.put("/api/transactions/{tx_id}", response_model=TransactionOut)
def update_transaction(
    tx_id: int,
    payload: TransactionIn,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tx = (
        db.query(models.Transaction)
        .filter(models.Transaction.id == tx_id, models.Transaction.user_id == user.id)
        .first()
    )
    if not tx:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found"
        )
    category = payload.category or categorize(payload.description, db=db, user_id=user.id)
    txn_type = payload.txn_type or (
        "income" if category.lower() == "income" else "expense"
    )
    tx.date = payload.date.isoformat()
    tx.description = payload.description
    tx.amount = payload.amount
    tx.category = category
    tx.txn_type = txn_type
    tx.merchant = payload.merchant
    db.commit()
    db.refresh(tx)
    return tx


@app.delete("/api/transactions/{tx_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_transaction(
    tx_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tx = (
        db.query(models.Transaction)
        .filter(models.Transaction.id == tx_id, models.Transaction.user_id == user.id)
        .first()
    )
    if not tx:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found"
        )
    db.delete(tx)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/api/prediction")
def get_prediction(
    user: models.User = Depends(get_current_user), db: Session = Depends(get_db)
):
    today = datetime.now(timezone.utc).date()
    cutoff = (today - timedelta(days=29)).isoformat()
    txs = (
        db.query(models.Transaction)
        .filter(
            models.Transaction.user_id == user.id,
            models.Transaction.txn_type == "expense",
            models.Transaction.date >= cutoff,
        )
        .all()
    )
    burn = predict_monthly_burn(txs)
    return {"monthly_burn": burn}


@app.get("/api/dashboard", response_model=DashboardResponse)
def get_dashboard(
    limit: int = Query(default=50, ge=1, le=200),
    period: Literal["7d", "30d", "90d", "month", "all"] = Query(default="all"),
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    today = datetime.now(timezone.utc).date()
    upper_date = today + timedelta(days=1)
    start_date = _period_start_date(period, today)

    base_filter = [models.Transaction.user_id == user.id]
    period_filter = list(base_filter)
    if start_date is not None:
        period_filter.append(models.Transaction.date >= start_date.isoformat())
        period_filter.append(models.Transaction.date <= upper_date.isoformat())

    recent = (
        db.query(models.Transaction)
        .filter(*period_filter)
        .order_by(models.Transaction.date.desc(), models.Transaction.id.desc())
        .limit(limit)
        .all()
    )

    totals_rows = (
        db.query(models.Transaction.txn_type, func.sum(models.Transaction.amount))
        .filter(*period_filter)
        .group_by(models.Transaction.txn_type)
        .all()
    )
    totals_map = {txn_type: _quantize(total) for txn_type, total in totals_rows}
    total_income = totals_map.get("income", Decimal("0.00"))
    total_expense = totals_map.get("expense", Decimal("0.00"))
    balance = _quantize(total_income - total_expense)

    # 30-day rolling burn forecast always uses the recent 30-day window.
    burn_cutoff = today - timedelta(days=29)
    burn_txs = (
        db.query(models.Transaction)
        .filter(
            models.Transaction.user_id == user.id,
            models.Transaction.txn_type == "expense",
            models.Transaction.date >= burn_cutoff.isoformat(),
            models.Transaction.date <= upper_date.isoformat(),
        )
        .all()
    )
    burn_pred = predict_monthly_burn(burn_txs)

    savings_rate: Optional[float] = None
    if total_income > Decimal("0.00"):
        savings_rate = float(
            _quantize(((total_income - total_expense) / total_income) * Decimal(100))
        )

    runway_months: Optional[float] = None
    if balance > Decimal("0.00") and burn_pred > 0:
        runway_months = round(float(balance) / burn_pred, 1)

    # Cashflow series scoped to selected period (defaults to last 30 days when period == 'all').
    cashflow_start = start_date or burn_cutoff
    cashflow_txs = (
        db.query(models.Transaction)
        .filter(
            models.Transaction.user_id == user.id,
            models.Transaction.date >= cashflow_start.isoformat(),
            models.Transaction.date <= upper_date.isoformat(),
        )
        .all()
    )

    daily_income: dict[DateType, Decimal] = defaultdict(lambda: Decimal("0.00"))
    daily_expense: dict[DateType, Decimal] = defaultdict(lambda: Decimal("0.00"))
    for tx in cashflow_txs:
        try:
            dt = DateType.fromisoformat(tx.date)
        except ValueError:
            continue
        amt = _quantize(tx.amount)
        if tx.txn_type == "income":
            daily_income[dt] += amt
        else:
            daily_expense[dt] += amt

    cashflow_points: List[CashflowPoint] = []
    for day in sorted(set(daily_income.keys()) | set(daily_expense.keys())):
        inc = _quantize(daily_income.get(day, Decimal("0.00")))
        exp = _quantize(daily_expense.get(day, Decimal("0.00")))
        cashflow_points.append(
            CashflowPoint(
                date=day.isoformat(),
                income=float(inc),
                expense=float(exp),
                net=float(_quantize(inc - exp)),
            )
        )

    # Monthly income vs. expense comparison (last 6 months).
    six_months_ago = (today.replace(day=1) - timedelta(days=155)).replace(day=1)
    monthly_txs = (
        db.query(models.Transaction)
        .filter(
            models.Transaction.user_id == user.id,
            models.Transaction.date >= six_months_ago.isoformat(),
            models.Transaction.date <= upper_date.isoformat(),
        )
        .all()
    )
    monthly_inc: dict[str, Decimal] = defaultdict(lambda: Decimal("0.00"))
    monthly_exp: dict[str, Decimal] = defaultdict(lambda: Decimal("0.00"))
    for tx in monthly_txs:
        if len(tx.date) >= 7:
            ym = tx.date[:7]
            if tx.txn_type == "income":
                monthly_inc[ym] += _quantize(tx.amount)
            else:
                monthly_exp[ym] += _quantize(tx.amount)
    monthly_comparison: List[MonthlyPoint] = []
    for ym in sorted(set(monthly_inc.keys()) | set(monthly_exp.keys()))[-6:]:
        inc = _quantize(monthly_inc.get(ym, Decimal("0.00")))
        exp = _quantize(monthly_exp.get(ym, Decimal("0.00")))
        monthly_comparison.append(
            MonthlyPoint(
                month=ym,
                income=float(inc),
                expense=float(exp),
                net=float(_quantize(inc - exp)),
            )
        )

    # Category rollup strictly filtered by user_id and selected period.
    category_totals = (
        db.query(models.Transaction.category, func.sum(models.Transaction.amount))
        .filter(*period_filter, models.Transaction.txn_type == "expense")
        .group_by(models.Transaction.category)
        .order_by(func.sum(models.Transaction.amount).desc())
        .all()
    )
    categories = [
        DashboardCategory(
            name=cat or "Uncategorized", total=float(_quantize(total))
        )
        for cat, total in category_totals
    ]

    budgets = _build_budgets_summary(db, user.id)
    goals_rows = (
        db.query(models.SavingsGoal)
        .filter(models.SavingsGoal.user_id == user.id)
        .order_by(models.SavingsGoal.created_at.desc(), models.SavingsGoal.id.desc())
        .all()
    )
    goals = [_goal_to_out(g) for g in goals_rows]

    return DashboardResponse(
        period=period,
        balance=float(balance),
        total_income=float(total_income),
        total_expense=float(total_expense),
        monthly_burn_pred=burn_pred,
        savings_rate=savings_rate,
        runway_months=runway_months,
        recent=recent,
        categories=categories,
        cashflow=cashflow_points,
        monthly_comparison=monthly_comparison,
        budgets=budgets,
        goals=goals,
    )
