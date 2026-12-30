"use client"

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

type TxType = 'income' | 'expense'

type Tx = {
  id: number
  date: string
  description: string
  amount: number
  category?: string | null
  txn_type: TxType
  merchant?: string | null
}

type CategoryRule = {
  id: number
  keyword: string
  category: string
  scope: 'mine' | 'global'
}

type BudgetSummary = {
  id: number
  category: string
  monthly_limit: number
  spent_30d: number
  percent_used: number
}

type DashboardCategory = { name: string; total: number }
type CashflowPoint = { date: string; income: number; expense: number; net: number }
type TokenResponse = { access_token: string; token_type: string }

type DashboardResponse = {
  balance: number
  total_income: number
  total_expense: number
  monthly_burn_pred: number
  recent: Tx[]
  categories: DashboardCategory[]
  cashflow: CashflowPoint[]
  budgets: BudgetSummary[]
}

type DemoState = {
  nextId: number
  transactions: Tx[]
  rules: CategoryRule[]
  budgets: Array<{ id: number; category: string; monthly_limit: number }>
}

type ToastState = {
  kind: 'success' | 'error'
  message: string
}

const API_URL = ((process.env.NEXT_PUBLIC_API_URL as string | undefined) || 'http://localhost:8000')
  .trim()
  .replace(/\/$/, '')

const DEMO_STORAGE_KEY = 'finance_app_local_demo_v1'

const DEFAULT_KEYWORDS: Record<string, string> = {
  grocery: 'Food',
  market: 'Food',
  supermarket: 'Food',
  coffee: 'Food',
  restaurant: 'Food',
  uber: 'Transport',
  lyft: 'Transport',
  gas: 'Transport',
  fuel: 'Transport',
  rent: 'Housing',
  mortgage: 'Housing',
  netflix: 'Entertainment',
  spotify: 'Entertainment',
  gym: 'Health',
  doctor: 'Health',
  insurance: 'Insurance',
  salary: 'Income',
  payroll: 'Income',
  bonus: 'Income',
}

const SUGGESTED_CATEGORIES = [
  'Food',
  'Groceries',
  'Housing',
  'Transport',
  'Utilities',
  'Entertainment',
  'Health',
  'Insurance',
  'Shopping',
  'Income',
]

const currency = (n: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(n) ? n : 0)

const compactCurrency = (n: number) => {
  if (!Number.isFinite(n)) return '$0'
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`
  return `${sign}$${Math.round(abs)}`
}

function sanitizeCsvCell(value: string): string {
  if (value && ['=', '+', '-', '@', '\t', '\r'].includes(value[0])) {
    return `'${value}`
  }
  return value
}

function createInitialDemoState(): DemoState {
  const today = new Date()
  const isoOffset = (daysAgo: number) => {
    const d = new Date(today)
    d.setDate(d.getDate() - daysAgo)
    return d.toISOString().slice(0, 10)
  }
  return {
    nextId: 5,
    transactions: [
      {
        id: 1,
        date: isoOffset(14),
        description: 'Monthly Salary',
        amount: 4200,
        category: 'Income',
        txn_type: 'income',
        merchant: 'Employer',
      },
      {
        id: 2,
        date: isoOffset(10),
        description: 'Apartment Rent',
        amount: 1450,
        category: 'Housing',
        txn_type: 'expense',
        merchant: 'Oakwood Properties',
      },
      {
        id: 3,
        date: isoOffset(5),
        description: 'Weekly Grocery Run',
        amount: 142.5,
        category: 'Food',
        txn_type: 'expense',
        merchant: 'Fresh Market',
      },
      {
        id: 4,
        date: isoOffset(1),
        description: 'Morning Coffee',
        amount: 6.75,
        category: 'Food',
        txn_type: 'expense',
        merchant: 'Roastery',
      },
    ],
    rules: [],
    budgets: [
      { id: 1, category: 'Food', monthly_limit: 400 },
      { id: 2, category: 'Housing', monthly_limit: 1500 },
    ],
  }
}

function computeDemoDashboard(state: DemoState): DashboardResponse {
  const total_income = Number(
    state.transactions
      .filter((t) => t.txn_type === 'income')
      .reduce((acc, t) => acc + t.amount, 0)
      .toFixed(2)
  )
  const total_expense = Number(
    state.transactions
      .filter((t) => t.txn_type === 'expense')
      .reduce((acc, t) => acc + t.amount, 0)
      .toFixed(2)
  )
  const balance = Number((total_income - total_expense).toFixed(2))

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const cutoff = new Date(today)
  cutoff.setDate(cutoff.getDate() - 29)

  let windowExpense = 0
  let earliestExpense: Date | null = null
  const byDay = new Map<string, { income: number; expense: number }>()
  const byCatAll = new Map<string, number>()
  const byCat30 = new Map<string, number>()

  for (const t of state.transactions) {
    const cat = t.category || 'Uncategorized'
    if (t.txn_type === 'expense') {
      byCatAll.set(cat, Number(((byCatAll.get(cat) || 0) + t.amount).toFixed(2)))
    }
    const dt = new Date(`${t.date}T00:00:00`)
    if (Number.isNaN(dt.getTime()) || dt < cutoff || dt > today) continue

    const entry = byDay.get(t.date) || { income: 0, expense: 0 }
    if (t.txn_type === 'income') {
      entry.income = Number((entry.income + t.amount).toFixed(2))
    } else {
      entry.expense = Number((entry.expense + t.amount).toFixed(2))
      windowExpense += t.amount
      if (!earliestExpense || dt < earliestExpense) earliestExpense = dt
      const key = cat.toLowerCase()
      byCat30.set(key, Number(((byCat30.get(key) || 0) + t.amount).toFixed(2)))
    }
    byDay.set(t.date, entry)
  }

  let monthly_burn_pred = 0
  if (earliestExpense && windowExpense > 0) {
    const spanDays = Math.max(
      1,
      Math.min(30, Math.floor((today.getTime() - earliestExpense.getTime()) / 86_400_000) + 1)
    )
    monthly_burn_pred =
      spanDays < 7
        ? Number(windowExpense.toFixed(2))
        : Number(((windowExpense / spanDays) * 30).toFixed(2))
  }

  const cashflow: CashflowPoint[] = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      income: v.income,
      expense: v.expense,
      net: Number((v.income - v.expense).toFixed(2)),
    }))

  const categories: DashboardCategory[] = Array.from(byCatAll.entries())
    .map(([name, total]) => ({ name, total }))
    .sort((a, b) => b.total - a.total)

  const budgets: BudgetSummary[] = state.budgets.map((b) => {
    const spent = byCat30.get(b.category.toLowerCase()) || 0
    const pct = b.monthly_limit > 0 ? Number(((spent / b.monthly_limit) * 100).toFixed(2)) : 0
    return {
      id: b.id,
      category: b.category,
      monthly_limit: b.monthly_limit,
      spent_30d: spent,
      percent_used: pct,
    }
  })

  const recent = [...state.transactions].sort((a, b) => {
    const cmp = b.date.localeCompare(a.date)
    return cmp !== 0 ? cmp : b.id - a.id
  })

  return {
    balance,
    total_income,
    total_expense,
    monthly_burn_pred,
    recent,
    categories,
    cashflow,
    budgets,
  }
}

function cleanErrorText(raw: string): string {
  return raw.replace(/^Value error,\s*/i, '').trim()
}

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json()
    if (typeof data?.detail === 'string') return cleanErrorText(data.detail)
    if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
      return cleanErrorText(String(data.detail[0].msg))
    }
  } catch {
    // ignore JSON parse errors
  }
  return fallback
}

function emptyTxForm() {
  return {
    date: new Date().toISOString().slice(0, 10),
    description: '',
    amount: '',
    category: '',
    txn_type: 'expense' as TxType,
    merchant: '',
  }
}

export default function Dashboard() {
  const [dash, setDash] = useState<DashboardResponse | null>(null)
  const [rules, setRules] = useState<CategoryRule[]>([])
  const [loading, setLoading] = useState(false)
  const [form, setForm] = useState(emptyTxForm)
  const [editingTxId, setEditingTxId] = useState<number | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [ruleForm, setRuleForm] = useState({ keyword: '', category: '' })
  const [budgetForm, setBudgetForm] = useState({ category: '', monthly_limit: '' })
  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | TxType>('all')
  const [token, setToken] = useState<string | null>(null)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authForm, setAuthForm] = useState({ email: '', password: '' })
  const [showPassword, setShowPassword] = useState(false)
  const [demoMode, setDemoMode] = useState(false)
  const [demoState, setDemoState] = useState<DemoState>(() => createInitialDemoState())

  const showToast = useCallback((kind: 'success' | 'error', message: string) => {
    setToast({ kind, message })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(timer)
  }, [toast])

  const persistDemoState = useCallback((next: DemoState) => {
    setDemoState(next)
    setDash(computeDemoDashboard(next))
    setRules(next.rules)
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // ignore storage quota issues
    }
  }, [])

  const handleLogout = useCallback(() => {
    setToken(null)
    setUserEmail(null)
    setDemoMode(false)
    setEditingTxId(null)
    setConfirmDeleteId(null)
    localStorage.removeItem('finance_token')
    localStorage.removeItem('finance_email')
    localStorage.removeItem('finance_guest')
    setDash(null)
    setRules([])
    setToast(null)
  }, [])

  const fetchDashboard = useCallback(async () => {
    if (!token) return
    try {
      setLoading(true)
      const headers: HeadersInit = { Authorization: `Bearer ${token}` }
      const [dashRes, rulesRes] = await Promise.all([
        fetch(`${API_URL}/api/dashboard`, { headers }),
        fetch(`${API_URL}/api/category-rules`, { headers }),
      ])

      if (dashRes.status === 401 || rulesRes.status === 401) {
        handleLogout()
        setAuthError('Session expired, please sign in again.')
        return
      }
      if (!dashRes.ok) {
        throw new Error(await extractErrorMessage(dashRes, 'Failed to load dashboard'))
      }

      const data: DashboardResponse = await dashRes.json()
      setDash(data)
      if (rulesRes.ok) {
        const rulesData: CategoryRule[] = await rulesRes.json()
        setRules(rulesData)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load dashboard'
      showToast('error', msg)
    } finally {
      setLoading(false)
    }
  }, [token, handleLogout, showToast])

  useEffect(() => {
    let active = true
    const hydrate = async () => {
      await Promise.resolve()
      if (!active) return
      const savedToken = localStorage.getItem('finance_token')
      const savedEmail = localStorage.getItem('finance_email')
      const savedDemo = localStorage.getItem('finance_guest') === '1'
      if (savedToken) {
        setToken(savedToken)
        if (savedEmail) setUserEmail(savedEmail)
      } else if (savedDemo) {
        setDemoMode(true)
        try {
          const raw = localStorage.getItem(DEMO_STORAGE_KEY)
          const parsed: DemoState = raw ? JSON.parse(raw) : createInitialDemoState()
          setDemoState(parsed)
          setDash(computeDemoDashboard(parsed))
          setRules(parsed.rules)
        } catch {
          const fresh = createInitialDemoState()
          setDemoState(fresh)
          setDash(computeDemoDashboard(fresh))
          setRules(fresh.rules)
        }
      }
    }
    void hydrate()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!token) return
    let active = true
    const initialLoad = async () => {
      await Promise.resolve()
      if (active) {
        await fetchDashboard()
      }
    }
    void initialLoad()
    const id = setInterval(() => {
      void fetchDashboard()
    }, 30_000)
    return () => {
      active = false
      clearInterval(id)
    }
  }, [token, fetchDashboard])

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setAuthError(null)
    const email = authForm.email.trim().toLowerCase()

    if (authMode === 'register') {
      if (authForm.password.length < 8) {
        setAuthError('Password must be at least 8 characters long.')
        return
      }
      if (!/[a-zA-Z]/.test(authForm.password) || !/\d/.test(authForm.password)) {
        setAuthError('Password must contain at least one letter and one number.')
        return
      }
    }

    try {
      if (authMode === 'register') {
        const res = await fetch(`${API_URL}/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: authForm.password }),
        })
        if (!res.ok) {
          throw new Error(await extractErrorMessage(res, 'Registration failed'))
        }
        const data: TokenResponse = await res.json()
        setToken(data.access_token)
        setUserEmail(email)
        setDemoMode(false)
        localStorage.setItem('finance_token', data.access_token)
        localStorage.setItem('finance_email', email)
        localStorage.removeItem('finance_guest')
      } else {
        const body = new URLSearchParams({ username: email, password: authForm.password })
        const res = await fetch(`${API_URL}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        })
        if (!res.ok) {
          throw new Error(await extractErrorMessage(res, 'Invalid credentials'))
        }
        const data: TokenResponse = await res.json()
        setToken(data.access_token)
        setUserEmail(email)
        setDemoMode(false)
        localStorage.setItem('finance_token', data.access_token)
        localStorage.setItem('finance_email', email)
        localStorage.removeItem('finance_guest')
      }
      setAuthForm({ email: '', password: '' })
      setShowPassword(false)
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed')
    }
  }

  const handleStartDemo = () => {
    setAuthError(null)
    setDemoMode(true)
    localStorage.setItem('finance_guest', '1')
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_KEY)
      const parsed: DemoState = raw ? JSON.parse(raw) : createInitialDemoState()
      persistDemoState(parsed)
    } catch {
      persistDemoState(createInitialDemoState())
    }
  }

  const handleStartEdit = (tx: Tx) => {
    setEditingTxId(tx.id)
    setConfirmDeleteId(null)
    setForm({
      date: tx.date,
      description: tx.description,
      amount: String(tx.amount),
      category: tx.category || '',
      txn_type: tx.txn_type,
      merchant: tx.merchant || '',
    })
  }

  const handleCancelEdit = () => {
    setEditingTxId(null)
    setForm(emptyTxForm())
  }

  const handleSubmitTransaction = async (e: React.FormEvent) => {
    e.preventDefault()

    const amountNum = Number(form.amount)
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      showToast('error', 'Amount must be greater than zero.')
      return
    }

    if (demoMode && !token) {
      const desc = form.description.trim()
      const descLower = desc.toLowerCase()
      let category = form.category.trim()
      if (!category) {
        const matchedRule = demoState.rules.find((r) => descLower.includes(r.keyword.toLowerCase()))
        if (matchedRule) {
          category = matchedRule.category
        } else {
          const matchedKey = Object.keys(DEFAULT_KEYWORDS).find((k) => descLower.includes(k))
          category = matchedKey ? DEFAULT_KEYWORDS[matchedKey] : 'Uncategorized'
        }
      }

      if (editingTxId !== null) {
        persistDemoState({
          ...demoState,
          transactions: demoState.transactions.map((t) =>
            t.id === editingTxId
              ? {
                  ...t,
                  date: form.date,
                  description: desc,
                  amount: Number(amountNum.toFixed(2)),
                  category,
                  txn_type: form.txn_type,
                  merchant: form.merchant.trim() || null,
                }
              : t
          ),
        })
        setEditingTxId(null)
        setForm(emptyTxForm())
        showToast('success', 'Transaction updated locally.')
        return
      }

      const nextTx: Tx = {
        id: demoState.nextId,
        date: form.date,
        description: desc,
        amount: Number(amountNum.toFixed(2)),
        category,
        txn_type: form.txn_type,
        merchant: form.merchant.trim() || null,
      }
      persistDemoState({
        ...demoState,
        nextId: demoState.nextId + 1,
        transactions: [nextTx, ...demoState.transactions],
      })
      setForm(emptyTxForm())
      showToast('success', 'Transaction saved locally.')
      return
    }

    try {
      const payload = {
        date: form.date,
        description: form.description.trim(),
        amount: Number(amountNum.toFixed(2)),
        category: form.category.trim() || null,
        txn_type: form.txn_type,
        merchant: form.merchant.trim() || null,
      }
      const isEditing = editingTxId !== null
      const url = isEditing
        ? `${API_URL}/api/transactions/${editingTxId}`
        : `${API_URL}/api/transactions`
      const res = await fetch(url, {
        method: isEditing ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        throw new Error(
          await extractErrorMessage(
            res,
            isEditing ? 'Failed to update transaction' : 'Failed to save transaction'
          )
        )
      }
      setEditingTxId(null)
      setForm(emptyTxForm())
      showToast('success', isEditing ? 'Transaction updated.' : 'Transaction saved.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save transaction')
    }
  }

  const handleDeleteTransaction = async (txId: number) => {
    setConfirmDeleteId(null)
    if (editingTxId === txId) {
      handleCancelEdit()
    }
    if (demoMode && !token) {
      persistDemoState({
        ...demoState,
        transactions: demoState.transactions.filter((t) => t.id !== txId),
      })
      showToast('success', 'Transaction deleted.')
      return
    }
    try {
      const res = await fetch(`${API_URL}/api/transactions/${txId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to delete transaction'))
      }
      showToast('success', 'Transaction deleted.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete transaction')
    }
  }

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault()
    const keyword = ruleForm.keyword.trim().toLowerCase()
    const category = ruleForm.category.trim()
    if (!keyword || !category) return

    if (demoMode && !token) {
      if (demoState.rules.some((r) => r.keyword.toLowerCase() === keyword)) {
        showToast('error', 'A rule for this keyword already exists.')
        return
      }
      persistDemoState({
        ...demoState,
        nextId: demoState.nextId + 1,
        rules: [{ id: demoState.nextId, keyword, category, scope: 'mine' }, ...demoState.rules],
      })
      setRuleForm({ keyword: '', category: '' })
      showToast('success', 'Auto-categorization rule saved locally.')
      return
    }

    try {
      const res = await fetch(`${API_URL}/api/category-rules`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ keyword, category }),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to save rule'))
      }
      setRuleForm({ keyword: '', category: '' })
      showToast('success', 'Auto-categorization rule saved.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not save rule')
    }
  }

  const handleDeleteRule = async (ruleId: number) => {
    if (demoMode && !token) {
      persistDemoState({
        ...demoState,
        rules: demoState.rules.filter((r) => r.id !== ruleId),
      })
      showToast('success', 'Rule removed.')
      return
    }
    try {
      const res = await fetch(`${API_URL}/api/category-rules/${ruleId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to delete rule'))
      }
      showToast('success', 'Rule removed.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete rule')
    }
  }

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault()
    const category = budgetForm.category.trim()
    const limitNum = Number(budgetForm.monthly_limit)
    if (!category || !Number.isFinite(limitNum) || limitNum <= 0) {
      showToast('error', 'Budget limit must be greater than zero.')
      return
    }

    if (demoMode && !token) {
      const existing = demoState.budgets.find(
        (b) => b.category.toLowerCase() === category.toLowerCase()
      )
      const nextBudgets = existing
        ? demoState.budgets.map((b) =>
            b.id === existing.id ? { ...b, category, monthly_limit: Number(limitNum.toFixed(2)) } : b
          )
        : [
            ...demoState.budgets,
            { id: demoState.nextId, category, monthly_limit: Number(limitNum.toFixed(2)) },
          ]
      persistDemoState({
        ...demoState,
        nextId: existing ? demoState.nextId : demoState.nextId + 1,
        budgets: nextBudgets,
      })
      setBudgetForm({ category: '', monthly_limit: '' })
      showToast('success', 'Budget saved locally.')
      return
    }

    try {
      const res = await fetch(`${API_URL}/api/budgets`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ category, monthly_limit: Number(limitNum.toFixed(2)) }),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to save budget'))
      }
      setBudgetForm({ category: '', monthly_limit: '' })
      showToast('success', 'Monthly budget saved.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save budget')
    }
  }

  const handleDeleteBudget = async (budgetId: number) => {
    if (demoMode && !token) {
      persistDemoState({
        ...demoState,
        budgets: demoState.budgets.filter((b) => b.id !== budgetId),
      })
      showToast('success', 'Budget removed.')
      return
    }
    try {
      const res = await fetch(`${API_URL}/api/budgets/${budgetId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to delete budget'))
      }
      showToast('success', 'Budget removed.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete budget')
    }
  }

  const handleExportCsv = async () => {
    try {
      let csvText = ''
      if (demoMode && !token) {
        const header = 'date,description,merchant,type,category,amount'
        const lines = demoState.transactions.map((t) =>
          [
            t.date,
            sanitizeCsvCell(t.description),
            sanitizeCsvCell(t.merchant || ''),
            t.txn_type,
            sanitizeCsvCell(t.category || 'Uncategorized'),
            t.amount.toFixed(2),
          ]
            .map((cell) => `"${cell.replace(/"/g, '""')}"`)
            .join(',')
        )
        csvText = [header, ...lines].join('\n')
      } else {
        const res = await fetch(`${API_URL}/api/transactions/export`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!res.ok) {
          throw new Error(await extractErrorMessage(res, 'Failed to export CSV'))
        }
        csvText = await res.text()
      }

      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'finance-app-transactions.csv'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      showToast('success', 'Exported finance-app-transactions.csv')
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not export CSV')
    }
  }

  const totalByCategory = useMemo(() => dash?.categories || [], [dash])
  const cashflowSeries = useMemo(() => dash?.cashflow || [], [dash])
  const budgetsList = useMemo(() => dash?.budgets || [], [dash])
  const totalCategorySpend = useMemo(
    () => totalByCategory.reduce((sum, item) => sum + item.total, 0),
    [totalByCategory]
  )

  const categoryOptions = useMemo(() => {
    const set = new Set<string>(SUGGESTED_CATEGORIES)
    for (const c of totalByCategory) set.add(c.name)
    for (const r of rules) set.add(r.category)
    return Array.from(set).sort()
  }, [totalByCategory, rules])

  const allRecent = useMemo(() => dash?.recent || [], [dash])
  const filteredRecent = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return allRecent.filter((t) => {
      if (typeFilter !== 'all' && t.txn_type !== typeFilter) return false
      if (!q) return true
      return (
        t.description.toLowerCase().includes(q) ||
        (t.merchant || '').toLowerCase().includes(q) ||
        (t.category || '').toLowerCase().includes(q)
      )
    })
  }, [allRecent, searchQuery, typeFilter])

  const hasFilters = Boolean(searchQuery.trim() || typeFilter !== 'all')

  if (!token && !demoMode) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-emerald-950 text-slate-50 flex flex-col justify-between">
        <main className="max-w-6xl w-full mx-auto px-4 py-16 grid md:grid-cols-2 gap-10 items-center">
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/icon-192.png"
                alt="Finance App icon"
                width={52}
                height={52}
                className="rounded-xl shadow-lg shadow-emerald-500/25 border border-emerald-500/30"
              />
              <div>
                <p className="text-xs uppercase tracking-[0.25em] text-emerald-300 font-semibold">
                  Finance App
                </p>
                <p className="text-xs text-slate-400">Personal Budgeting &amp; Cashflow</p>
              </div>
            </div>
            <h1 className="text-4xl md:text-5xl font-bold leading-tight">
              Stay on top of your cashflow.
            </h1>
            <p className="text-slate-300 text-lg">
              Track income and expenses, set category budgets, auto-categorize transactions, and
              monitor your 30-day rolling burn forecast.
            </p>
            <ul className="space-y-2 text-slate-200 text-sm">
              <li>- Strict per-user data isolation with JWT authentication</li>
              <li>- Accurate decimal accounting, monthly budgets, and CSV export</li>
              <li>- 30-day rolling cashflow trends and burn forecast</li>
            </ul>
          </div>

          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-6 shadow-2xl shadow-emerald-500/15 backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-xl font-semibold">
                {authMode === 'login' ? 'Sign in to Finance App' : 'Create your account'}
              </h2>
              <div className="flex gap-2 text-sm">
                <button
                  type="button"
                  className={`px-3 py-1 rounded-full font-medium transition ${
                    authMode === 'login'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                  }`}
                  onClick={() => {
                    setAuthMode('login')
                    setAuthError(null)
                  }}
                >
                  Login
                </button>
                <button
                  type="button"
                  className={`px-3 py-1 rounded-full font-medium transition ${
                    authMode === 'register'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                  }`}
                  onClick={() => {
                    setAuthMode('register')
                    setAuthError(null)
                  }}
                >
                  Register
                </button>
              </div>
            </div>
            {authError && (
              <p
                role="alert"
                className="text-sm text-rose-300 bg-rose-950/50 border border-rose-800/60 rounded-lg px-3 py-2 mb-3"
              >
                {authError}
              </p>
            )}
            <form className="space-y-3" onSubmit={handleAuthSubmit}>
              <div className="space-y-1">
                <label htmlFor="auth-email" className="text-sm text-slate-300">
                  Email
                </label>
                <input
                  id="auth-email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-400"
                  value={authForm.email}
                  onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                  type="email"
                  required
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-password" className="text-sm text-slate-300">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="text-xs text-slate-400 hover:text-emerald-300"
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
                <input
                  id="auth-password"
                  autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                  placeholder={authMode === 'register' ? 'Min 8 chars, letters & numbers' : 'Enter your password'}
                  className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-400"
                  value={authForm.password}
                  onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                  type={showPassword ? 'text' : 'password'}
                  minLength={authMode === 'register' ? 8 : 1}
                  required
                />
                {authMode === 'register' && (
                  <p className="text-xs text-slate-400">
                    Use at least 8 characters with letters and numbers.
                  </p>
                )}
              </div>
              <button
                type="submit"
                className="w-full bg-gradient-to-r from-emerald-400 to-cyan-400 text-slate-950 font-semibold rounded-lg py-2.5 shadow-lg shadow-emerald-500/25 hover:opacity-95 transition"
              >
                {authMode === 'login' ? 'Login & view dashboard' : 'Register & start tracking'}
              </button>
            </form>
            <div className="mt-3 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={handleStartDemo}
                className="w-full border border-slate-700 text-slate-200 rounded-lg py-2 text-sm hover:border-emerald-400 transition"
              >
                Try local demo (stays in your browser only)
              </button>
            </div>
          </div>
        </main>
        <Footer />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-50 flex flex-col justify-between">
      {/* Non-shifting floating toast notification */}
      {toast && (
        <div
          role={toast.kind === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-5 right-5 z-50 max-w-sm rounded-xl px-4 py-3 text-sm shadow-2xl border backdrop-blur flex items-center gap-3 ${
            toast.kind === 'error'
              ? 'bg-rose-950/90 border-rose-700 text-rose-100'
              : 'bg-emerald-950/90 border-emerald-700 text-emerald-100'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-xs opacity-75 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            Dismiss
          </button>
        </div>
      )}

      <datalist id="finance-category-suggestions">
        {categoryOptions.map((cat) => (
          <option key={cat} value={cat} />
        ))}
      </datalist>

      <div className="max-w-6xl w-full mx-auto px-4 py-10">
        <header className="flex flex-col gap-3 mb-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/icon-192.png"
                alt="Finance App icon"
                width={48}
                height={48}
                className="rounded-xl shadow-lg shadow-emerald-500/20 border border-emerald-500/30"
              />
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-emerald-300 font-semibold">
                  Finance App
                </p>
                <h1 className="text-2xl md:text-3xl font-bold">
                  Personal Finance &amp; Budgeting Dashboard
                </h1>
              </div>
            </div>
            <div className="text-right">
              <p className="text-sm text-slate-300">
                {token
                  ? `Signed in as ${userEmail}`
                  : 'Local Demo Mode (saved only in this browser)'}
              </p>
              <div className="flex justify-end gap-3 mt-1">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="text-xs px-2.5 py-1 rounded-md border border-slate-700 text-slate-200 hover:border-emerald-400 transition"
                >
                  Export CSV
                </button>
                {token ? (
                  <button
                    type="button"
                    className="text-sm text-cyan-300 hover:text-emerald-200"
                    onClick={handleLogout}
                  >
                    Logout
                  </button>
                ) : (
                  <button
                    type="button"
                    className="text-sm text-emerald-300 hover:text-emerald-100"
                    onClick={handleLogout}
                  >
                    Sign in / Register
                  </button>
                )}
              </div>
            </div>
          </div>
        </header>

        <section className="grid gap-4 md:grid-cols-4">
          <MetricCard
            title="Balance"
            value={dash ? currency(dash.balance) : '—'}
            accent="emerald"
            loading={loading}
          />
          <MetricCard
            title="Income"
            value={dash ? currency(dash.total_income) : '—'}
            accent="cyan"
            loading={loading}
          />
          <MetricCard
            title="Expenses"
            value={dash ? currency(dash.total_expense) : '—'}
            accent="rose"
            loading={loading}
          />
          <MetricCard
            title="30-day burn forecast"
            value={dash ? currency(dash.monthly_burn_pred) : '—'}
            accent="amber"
            loading={loading}
          />
        </section>

        <section className="mt-8 grid gap-6 lg:grid-cols-3 items-start">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-emerald-500/5">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <h2 className="font-semibold text-lg">Recent activity</h2>
                <div className="flex items-center gap-2">
                  <input
                    type="search"
                    placeholder="Search transactions..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-52 rounded-lg bg-slate-800 border border-slate-700 px-3 py-1.5 text-xs focus:outline-none focus:border-emerald-400"
                  />
                  <select
                    aria-label="Filter by transaction type"
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value as 'all' | TxType)}
                    className="rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">All</option>
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                  </select>
                </div>
              </div>
              <div className="overflow-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Description</th>
                      <th className="py-2 pr-3">Merchant</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-6 text-right">Amount</th>
                      <th className="py-2 pr-3">Category</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {filteredRecent.length ? (
                      filteredRecent.map((t) => (
                        <tr
                          key={t.id}
                          className={editingTxId === t.id ? 'bg-slate-800/50' : undefined}
                        >
                          <td className="py-2.5 pr-3 whitespace-nowrap">{t.date}</td>
                          <td className="py-2.5 pr-3">{t.description}</td>
                          <td className="py-2.5 pr-3 text-slate-400">{t.merchant || '—'}</td>
                          <td className="py-2.5 pr-3 capitalize">{t.txn_type}</td>
                          <td
                            className={`py-2.5 pr-6 text-right font-medium whitespace-nowrap ${
                              t.txn_type === 'expense' ? 'text-rose-300' : 'text-emerald-300'
                            }`}
                          >
                            {t.txn_type === 'expense' ? '-' : '+'}
                            {currency(t.amount)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className="inline-block rounded-md bg-slate-800/90 px-2 py-0.5 text-xs text-slate-200">
                              {t.category || 'Uncategorized'}
                            </span>
                          </td>
                          <td className="py-2.5 text-right whitespace-nowrap">
                            {confirmDeleteId === t.id ? (
                              <span className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteTransaction(t.id)}
                                  className="text-xs font-medium text-rose-400 hover:text-rose-300"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="text-xs text-slate-400 hover:text-slate-200"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(t)}
                                  className="text-xs text-cyan-300 hover:text-cyan-200 transition"
                                  aria-label={`Edit ${t.description}`}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(t.id)}
                                  className="text-xs text-slate-400 hover:text-rose-300 transition"
                                  aria-label={`Delete ${t.description}`}
                                >
                                  Delete
                                </button>
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td className="py-6 text-center text-slate-500" colSpan={7}>
                          {hasFilters
                            ? 'No transactions match your current filter.'
                            : 'No transactions yet — add your first income or expense on the right.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-cyan-500/5">
              <h2 className="font-semibold text-lg mb-3">Spending by category</h2>
              <div className="space-y-3">
                {totalByCategory.length === 0 && (
                  <p className="text-slate-500 text-sm">No expenses yet.</p>
                )}
                {totalByCategory.map((c) => {
                  const pct =
                    totalCategorySpend > 0
                      ? Math.min(100, Math.round((c.total / totalCategorySpend) * 100))
                      : 0
                  return (
                    <div key={c.name}>
                      <div className="flex justify-between text-sm text-slate-300">
                        <span>{c.name}</span>
                        <span>
                          {currency(c.total)}{' '}
                          <span className="text-xs text-slate-400">({pct}%)</span>
                        </span>
                      </div>
                      <div className="w-full h-2 bg-slate-800 rounded-full mt-1">
                        <div
                          className="h-2 rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-emerald-500/5">
              <h2 className="font-semibold text-lg mb-3">Monthly category budgets</h2>
              <div className="space-y-3 mb-4">
                {budgetsList.length === 0 && (
                  <p className="text-slate-500 text-sm">
                    No category budgets configured yet. Add one below to monitor 30-day spending.
                  </p>
                )}
                {budgetsList.map((b) => {
                  const barColor =
                    b.percent_used >= 100
                      ? 'bg-rose-400'
                      : b.percent_used >= 80
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  return (
                    <div key={b.id} className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-slate-200 font-medium">{b.category}</span>
                        <div className="flex items-center gap-3">
                          <span className="text-slate-300 text-xs">
                            {currency(b.spent_30d)} / {currency(b.monthly_limit)} (
                            {Math.round(b.percent_used)}%)
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDeleteBudget(b.id)}
                            className="text-xs text-slate-400 hover:text-rose-300"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                      <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-2 rounded-full ${barColor}`}
                          style={{ width: `${Math.min(100, b.percent_used)}%` }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
              <form className="grid sm:grid-cols-3 gap-2" onSubmit={handleSaveBudget}>
                <input
                  list="finance-category-suggestions"
                  className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                  placeholder="Category (e.g. Food)"
                  value={budgetForm.category}
                  onChange={(e) => setBudgetForm({ ...budgetForm, category: e.target.value })}
                  required
                />
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                  placeholder="Monthly limit ($)"
                  value={budgetForm.monthly_limit}
                  onChange={(e) => setBudgetForm({ ...budgetForm, monthly_limit: e.target.value })}
                  required
                />
                <button
                  type="submit"
                  className="bg-slate-800 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-500 hover:text-slate-950 font-medium rounded-lg py-2 text-sm transition"
                >
                  Save budget
                </button>
              </form>
            </div>
          </div>

          <div className="space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-amber-500/5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-semibold text-lg">
                  {editingTxId !== null ? 'Edit transaction' : 'Add transaction'}
                </h2>
                {editingTxId !== null && (
                  <button
                    type="button"
                    onClick={handleCancelEdit}
                    className="text-xs text-slate-400 hover:text-slate-200"
                  >
                    Cancel edit
                  </button>
                )}
              </div>
              <form className="space-y-3" onSubmit={handleSubmitTransaction}>
                <div className="space-y-1">
                  <label className="text-sm text-slate-300">Date</label>
                  <input
                    type="date"
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                    value={form.date}
                    onChange={(e) => setForm({ ...form, date: e.target.value })}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm text-slate-300">Description</label>
                  <input
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    placeholder="e.g. Coffee at Blue Bottle"
                    maxLength={200}
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-sm text-slate-300">Amount</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                      value={form.amount}
                      onChange={(e) => setForm({ ...form, amount: e.target.value })}
                      placeholder="0.00"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm text-slate-300">Type</label>
                    <select
                      className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                      value={form.txn_type}
                      onChange={(e) => setForm({ ...form, txn_type: e.target.value as TxType })}
                    >
                      <option value="expense">Expense</option>
                      <option value="income">Income</option>
                    </select>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-sm text-slate-300">Merchant (optional)</label>
                  <input
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                    value={form.merchant}
                    onChange={(e) => setForm({ ...form, merchant: e.target.value })}
                    placeholder="Starbucks"
                    maxLength={100}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm text-slate-300">Category (optional)</label>
                  <input
                    list="finance-category-suggestions"
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    placeholder="Auto-categorized if left blank"
                    maxLength={100}
                  />
                </div>
                <button
                  type="submit"
                  className="w-full bg-gradient-to-r from-emerald-400 to-cyan-400 text-slate-950 font-semibold rounded-lg py-2 shadow-lg shadow-emerald-500/25 hover:opacity-95 transition"
                >
                  {editingTxId !== null ? 'Update transaction' : 'Save transaction'}
                </button>
              </form>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-emerald-500/10">
              <h2 className="font-semibold text-lg mb-2">Auto-categorization rules</h2>
              <p className="text-xs text-slate-400 mb-3">
                Map keywords in descriptions to categories automatically.
              </p>
              <form className="space-y-3" onSubmit={handleAddRule}>
                <div className="space-y-1">
                  <label className="text-sm text-slate-300">Keyword</label>
                  <input
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                    value={ruleForm.keyword}
                    onChange={(e) => setRuleForm({ ...ruleForm, keyword: e.target.value })}
                    placeholder="e.g. trader joes"
                    maxLength={100}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm text-slate-300">Category</label>
                  <input
                    list="finance-category-suggestions"
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
                    value={ruleForm.category}
                    onChange={(e) => setRuleForm({ ...ruleForm, category: e.target.value })}
                    placeholder="Food, Transport, Income..."
                    maxLength={100}
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="w-full bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 font-semibold rounded-lg py-2 shadow-lg shadow-emerald-500/25 hover:opacity-95 transition"
                >
                  Save rule
                </button>
              </form>

              {rules.length > 0 && (
                <ul className="mt-4 space-y-2 border-t border-slate-800 pt-3 text-xs">
                  {rules.map((r) => (
                    <li key={r.id} className="flex items-center justify-between text-slate-300">
                      <span>
                        <code className="text-emerald-300">{r.keyword}</code> &rarr; {r.category}
                      </span>
                      {r.scope === 'mine' && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRule(r.id)}
                          className="text-slate-400 hover:text-rose-300"
                        >
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>

        <section className="mt-8 grid gap-6 md:grid-cols-2">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-cyan-500/5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-lg">Net cashflow (last 30 days)</h2>
              {loading && <span className="text-xs text-slate-400">Loading...</span>}
            </div>
            <div className="h-64">
              {cashflowSeries.length === 0 ? (
                <p className="text-sm text-slate-500">Add some transactions to see trends.</p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={cashflowSeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                    <XAxis dataKey="date" stroke="#94a3b8" fontSize={12} />
                    <YAxis
                      stroke="#94a3b8"
                      fontSize={12}
                      tickFormatter={(v) => compactCurrency(Number(v))}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: '0.5rem',
                      }}
                      formatter={(value, name) => [
                        currency(Number(value)),
                        String(name).charAt(0).toUpperCase() + String(name).slice(1),
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Line
                      type="linear"
                      dataKey="net"
                      name="Net"
                      stroke="#34d399"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                    <Line
                      type="linear"
                      dataKey="expense"
                      name="Expense"
                      stroke="#fb7185"
                      strokeWidth={1.75}
                      dot={{ r: 3 }}
                    />
                    <Line
                      type="linear"
                      dataKey="income"
                      name="Income"
                      stroke="#38bdf8"
                      strokeWidth={1.75}
                      dot={{ r: 3 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-emerald-500/5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-lg">Category breakdown</h2>
              {loading && <span className="text-xs text-slate-400">Loading...</span>}
            </div>
            <div className="h-64">
              {totalByCategory.length === 0 ? (
                <p className="text-sm text-slate-500">No expenses yet.</p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={totalByCategory} layout="vertical" margin={{ left: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                    <XAxis
                      type="number"
                      stroke="#94a3b8"
                      fontSize={12}
                      tickFormatter={(v) => compactCurrency(Number(v))}
                    />
                    <YAxis dataKey="name" type="category" stroke="#94a3b8" fontSize={12} width={100} />
                    <Tooltip
                      cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: '0.5rem',
                      }}
                      formatter={(value) => [currency(Number(value)), 'Spent']}
                    />
                    <Bar dataKey="total" name="Spent" fill="url(#catFill)" radius={6} />
                    <defs>
                      <linearGradient id="catFill" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="#22d3ee" />
                        <stop offset="100%" stopColor="#34d399" />
                      </linearGradient>
                    </defs>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </section>
      </div>
      <Footer />
    </div>
  )
}

function MetricCard({
  title,
  value,
  accent,
  loading,
}: {
  title: string
  value: string
  accent: 'emerald' | 'cyan' | 'rose' | 'amber'
  loading?: boolean
}) {
  const ring = {
    emerald: 'from-emerald-400 to-cyan-400',
    cyan: 'from-cyan-400 to-sky-400',
    rose: 'from-rose-400 to-orange-400',
    amber: 'from-amber-300 to-lime-300',
  }[accent]

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-emerald-500/5">
      <p className="text-xs text-slate-400 uppercase tracking-wide">{title}</p>
      <p className="mt-2 text-2xl font-semibold">{loading ? 'Loading...' : value}</p>
      <div className={`mt-3 h-1 w-16 rounded-full bg-gradient-to-r ${ring}`} />
    </div>
  )
}

function Footer() {
  return (
    <footer className="border-t border-slate-900 py-5 px-4 text-center text-xs text-slate-500">
      Finance App &middot; Informational personal budgeting tool only — not financial, tax, or
      investment advice &middot; MIT License
    </footer>
  )
}
