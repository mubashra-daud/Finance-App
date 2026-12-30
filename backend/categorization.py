"""Shared auto-categorization keywords and matching logic for Finance App."""

from typing import Iterable, Tuple

KEYWORD_CATEGORIES = {
    "grocery": "Food",
    "market": "Food",
    "supermarket": "Food",
    "coffee": "Food",
    "restaurant": "Food",
    "uber": "Transport",
    "lyft": "Transport",
    "gas": "Transport",
    "fuel": "Transport",
    "transit": "Transport",
    "rent": "Housing",
    "mortgage": "Housing",
    "utility": "Utilities",
    "electric": "Utilities",
    "internet": "Utilities",
    "netflix": "Entertainment",
    "spotify": "Entertainment",
    "movie": "Entertainment",
    "gym": "Health",
    "doctor": "Health",
    "pharmacy": "Health",
    "insurance": "Insurance",
    "salary": "Income",
    "payroll": "Income",
    "bonus": "Income",
    "dividend": "Income",
}


def categorize_description(
    description: str,
    custom_rules: Iterable[Tuple[str, str]] = (),
    fallback: str = "Uncategorized",
) -> str:
    """Match description against ordered custom rules first, then built-in keywords."""
    desc_l = (description or "").lower()
    for keyword, category in custom_rules:
        if keyword and keyword.lower() in desc_l:
            return category

    for keyword, category in KEYWORD_CATEGORIES.items():
        if keyword in desc_l:
            return category

    return fallback
