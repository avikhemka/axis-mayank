from typing import Literal

from pydantic import BaseModel, Field, field_validator


def _strip(v):
    return v.strip() if isinstance(v, str) else v


class Clean(BaseModel):
    @field_validator("*", mode="before")
    @classmethod
    def strip_strings(cls, v):
        return _strip(v)


class RegisterIn(Clean):
    username: str = Field(min_length=2, max_length=40)
    password: str = Field(min_length=8, max_length=128)
    designation: Literal["acct", "head"] = "acct"


class SetupIn(Clean):
    username: str = Field(min_length=2, max_length=40)
    password: str = Field(min_length=8, max_length=128)
    setupCode: str = ""


class NewUserIn(Clean):
    username: str = Field(min_length=2, max_length=40)
    role: Literal["head", "acct"] = "acct"


class AssistantIn(Clean):
    provider: Literal["anthropic", "openrouter", "openai", "custom"]
    baseUrl: str = Field(default="", max_length=300)
    model: str = Field(default="", max_length=200)
    apiKey: str = Field(default="", max_length=500)  # blank = keep the saved key
    enabled: bool = True


class LoginIn(Clean):
    username: str
    password: str


class PasswordIn(Clean):
    current: str
    new: str = Field(min_length=8, max_length=128)


class BranchIn(Clean):
    name: str = Field(min_length=1, max_length=80)
    city: str = Field(default="", max_length=80)


class CustomerIn(Clean):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=5, max_length=30)
    branchIds: list[str] = []
    cycleDays: int = Field(default=0, ge=0, le=3650)
    termsDays: int = Field(default=30, ge=0, le=3650)
    creditLimit: float = Field(default=0, ge=0)
    notes: str = Field(default="", max_length=2000)


class ProductIn(Clean):
    name: str = Field(min_length=1, max_length=120)
    sku: str = Field(default="", max_length=60)
    unit: str = Field(default="pcs", max_length=20)
    price: float = Field(ge=0)
    reorderAt: int = Field(default=0, ge=0)

    @field_validator("unit")
    @classmethod
    def default_unit(cls, v):
        return v or "pcs"


class StockIn(Clean):
    branchId: str
    productId: str
    qty: int = Field(ge=0)
    reason: str = Field(default="", max_length=200)


class OrderLineIn(BaseModel):
    productId: str
    qty: int = Field(gt=0)
    price: float = Field(ge=0)


class OrderIn(Clean):
    customerId: str
    branchId: str
    lines: list[OrderLineIn] = Field(min_length=1, max_length=100)
    dueDays: int = Field(default=30, ge=0, le=3650)
    note: str = Field(default="", max_length=500)


class ApproveOrderIn(BaseModel):
    force: bool = False


class NoteIn(Clean):
    note: str = Field(default="", max_length=1000)


class ReasonIn(Clean):
    reason: str = Field(min_length=1, max_length=500)


class CancelOrderIn(ReasonIn):
    restock: bool = True


class PaymentIn(Clean):
    orderId: str
    amount: float = Field(gt=0)
    method: Literal["Cash", "Bank transfer", "Cheque", "Mobile wallet"] = "Cash"
    note: str = Field(default="", max_length=300)


class ExpenseIn(Clean):
    type: Literal["business", "employee", "customer"]
    category: str = Field(min_length=1, max_length=60)
    amount: float = Field(gt=0)
    description: str = Field(min_length=1, max_length=1000)
    employee: str = Field(default="", max_length=80)
    customerId: str = ""


class ReturnLineIn(BaseModel):
    idx: int = Field(ge=0)
    qty: int = Field(gt=0)


class ReturnIn(Clean):
    orderId: str
    lines: list[ReturnLineIn] = Field(min_length=1)
    restock: bool = True
    reason: str = Field(min_length=1, max_length=300)


class AccessIn(BaseModel):
    role: Literal["head", "acct"]


class MessageIn(Clean):
    text: str = Field(min_length=1, max_length=4000)


class AskIn(Clean):
    question: str = Field(min_length=1, max_length=4000)
