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
type PeriodKey = '7d' | '30d' | '90d' | 'month' | 'all'
type TabKey = 'overview' | 'transactions' | 'planning'
type CurrencyCode = 'USD' | 'PKR' | 'EUR' | 'GBP' | 'AED' | 'CAD'
type ThemeMode = 'dark' | 'light'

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

type GoalSummary = {
  id: number
  name: string
  target_amount: number
  current_amount: number
  target_date?: string | null
  percent_complete: number
}

type DashboardCategory = { name: string; total: number }
type CashflowPoint = { date: string; income: number; expense: number; net: number }
type MonthlyPoint = { month: string; income: number; expense: number; net: number }
type TokenResponse = { access_token: string; token_type: string }

type DashboardResponse = {
  period: PeriodKey
  balance: number
  total_income: number
  total_expense: number
  monthly_burn_pred: number
  savings_rate?: number | null
  runway_months?: number | null
  recent: Tx[]
  categories: DashboardCategory[]
  cashflow: CashflowPoint[]
  monthly_comparison: MonthlyPoint[]
  budgets: BudgetSummary[]
  goals: GoalSummary[]
}

type DemoState = {
  nextId: number
  transactions: Tx[]
  rules: CategoryRule[]
  budgets: Array<{ id: number; category: string; monthly_limit: number }>
  goals: Array<{
    id: number
    name: string
    target_amount: number
    current_amount: number
    target_date?: string | null
  }>
}

type ToastState = {
  kind: 'success' | 'error'
  message: string
}

const API_URL = ((process.env.NEXT_PUBLIC_API_URL as string | undefined) || 'http://localhost:8000')
  .trim()
  .replace(/\/$/, '')

const DEMO_STORAGE_KEY = 'finance_app_local_demo_v2'

const CURRENCIES: Array<{ code: CurrencyCode; label: string; symbol: string }> = [
  { code: 'USD', label: 'USD ($)', symbol: '$' },
  { code: 'PKR', label: 'PKR (Rs)', symbol: 'Rs ' },
  { code: 'EUR', label: 'EUR (€)', symbol: '€' },
  { code: 'GBP', label: 'GBP (£)', symbol: '£' },
  { code: 'AED', label: 'AED', symbol: 'AED ' },
  { code: 'CAD', label: 'CAD ($)', symbol: 'CA$' },
]

const PERIOD_OPTIONS: Array<{ key: PeriodKey; label: string }> = [
  { key: '7d', label: '7D' },
  { key: '30d', label: '30D' },
  { key: '90d', label: '90D' },
  { key: 'month', label: 'This Month' },
  { key: 'all', label: 'All Time' },
]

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
  utility: 'Utilities',
  electric: 'Utilities',
  internet: 'Utilities',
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

function formatMoney(n: number, currencyCode: CurrencyCode): string {
  const safe = Number.isFinite(n) ? n : 0
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safe)
  } catch {
    return `${currencyCode} ${safe.toFixed(2)}`
  }
}

function formatCompactMoney(n: number, currencyCode: CurrencyCode): string {
  const symbol = CURRENCIES.find((c) => c.code === currencyCode)?.symbol || '$'
  if (!Number.isFinite(n)) return `${symbol}0`
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1_000_000) return `${sign}${symbol}${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}${symbol}${(abs / 1_000).toFixed(1)}k`
  return `${sign}${symbol}${Math.round(abs)}`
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
    nextId: 10,
    transactions: [
      {
        id: 1,
        date: isoOffset(42),
        description: 'Previous Month Salary',
        amount: 4200,
        category: 'Income',
        txn_type: 'income',
        merchant: 'Employer',
      },
      {
        id: 2,
        date: isoOffset(38),
        description: 'Previous Month Rent',
        amount: 1450,
        category: 'Housing',
        txn_type: 'expense',
        merchant: 'Oakwood Properties',
      },
      {
        id: 3,
        date: isoOffset(14),
        description: 'Monthly Salary',
        amount: 4400,
        category: 'Income',
        txn_type: 'income',
        merchant: 'Employer',
      },
      {
        id: 4,
        date: isoOffset(10),
        description: 'Apartment Rent',
        amount: 1450,
        category: 'Housing',
        txn_type: 'expense',
        merchant: 'Oakwood Properties',
      },
      {
        id: 5,
        date: isoOffset(5),
        description: 'Weekly Grocery Run',
        amount: 164.5,
        category: 'Food',
        txn_type: 'expense',
        merchant: 'Fresh Market',
      },
      {
        id: 6,
        date: isoOffset(2),
        description: 'Uber City Ride',
        amount: 28.4,
        category: 'Transport',
        txn_type: 'expense',
        merchant: 'Uber',
      },
      {
        id: 7,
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
      { id: 3, category: 'Transport', monthly_limit: 150 },
    ],
    goals: [
      {
        id: 1,
        name: 'Emergency Fund',
        target_amount: 10000,
        current_amount: 4250,
        target_date: '2027-06-01',
      },
      {
        id: 2,
        name: 'New Laptop',
        target_amount: 1800,
        current_amount: 1150,
        target_date: '2027-03-01',
      },
    ],
  }
}

function periodStartDate(period: PeriodKey, today: Date): Date | null {
  const start = new Date(today)
  if (period === '7d') {
    start.setDate(start.getDate() - 6)
    return start
  }
  if (period === '30d') {
    start.setDate(start.getDate() - 29)
    return start
  }
  if (period === '90d') {
    start.setDate(start.getDate() - 89)
    return start
  }
  if (period === 'month') {
    return new Date(today.getFullYear(), today.getMonth(), 1)
  }
  return null
}

function computeDemoDashboard(state: DemoState, period: PeriodKey): DashboardResponse {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const start = periodStartDate(period, today)
  const burnCutoff = new Date(today)
  burnCutoff.setDate(burnCutoff.getDate() - 29)
  const cashflowStart = start || burnCutoff

  const periodTxs = state.transactions.filter((t) => {
    if (!start) return true
    const dt = new Date(`${t.date}T00:00:00`)
    return !Number.isNaN(dt.getTime()) && dt >= start && dt <= today
  })

  const total_income = Number(
    periodTxs
      .filter((t) => t.txn_type === 'income')
      .reduce((acc, t) => acc + t.amount, 0)
      .toFixed(2)
  )
  const total_expense = Number(
    periodTxs
      .filter((t) => t.txn_type === 'expense')
      .reduce((acc, t) => acc + t.amount, 0)
      .toFixed(2)
  )
  const balance = Number((total_income - total_expense).toFixed(2))

  let windowExpense = 0
  let earliestExpense: Date | null = null
  const byDay = new Map<string, { income: number; expense: number }>()
  const byCatPeriod = new Map<string, number>()
  const byCat30 = new Map<string, number>()
  const byMonth = new Map<string, { income: number; expense: number }>()

  for (const t of periodTxs) {
    const cat = t.category || 'Uncategorized'
    if (t.txn_type === 'expense') {
      byCatPeriod.set(cat, Number(((byCatPeriod.get(cat) || 0) + t.amount).toFixed(2)))
    }
  }

  for (const t of state.transactions) {
    const dt = new Date(`${t.date}T00:00:00`)
    if (Number.isNaN(dt.getTime()) || dt > today) continue

    const ym = t.date.slice(0, 7)
    const mEntry = byMonth.get(ym) || { income: 0, expense: 0 }
    if (t.txn_type === 'income') {
      mEntry.income = Number((mEntry.income + t.amount).toFixed(2))
    } else {
      mEntry.expense = Number((mEntry.expense + t.amount).toFixed(2))
    }
    byMonth.set(ym, mEntry)

    if (dt >= cashflowStart) {
      const entry = byDay.get(t.date) || { income: 0, expense: 0 }
      if (t.txn_type === 'income') {
        entry.income = Number((entry.income + t.amount).toFixed(2))
      } else {
        entry.expense = Number((entry.expense + t.amount).toFixed(2))
      }
      byDay.set(t.date, entry)
    }

    if (dt >= burnCutoff && t.txn_type === 'expense') {
      windowExpense += t.amount
      if (!earliestExpense || dt < earliestExpense) earliestExpense = dt
      const key = (t.category || 'Uncategorized').toLowerCase()
      byCat30.set(key, Number(((byCat30.get(key) || 0) + t.amount).toFixed(2)))
    }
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

  const savings_rate =
    total_income > 0 ? Number((((total_income - total_expense) / total_income) * 100).toFixed(1)) : null
  const runway_months =
    balance > 0 && monthly_burn_pred > 0 ? Number((balance / monthly_burn_pred).toFixed(1)) : null

  const cashflow: CashflowPoint[] = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      income: v.income,
      expense: v.expense,
      net: Number((v.income - v.expense).toFixed(2)),
    }))

  const monthly_comparison: MonthlyPoint[] = Array.from(byMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([month, v]) => ({
      month,
      income: v.income,
      expense: v.expense,
      net: Number((v.income - v.expense).toFixed(2)),
    }))

  const categories: DashboardCategory[] = Array.from(byCatPeriod.entries())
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

  const goals: GoalSummary[] = (state.goals || []).map((g) => ({
    ...g,
    percent_complete:
      g.target_amount > 0 ? Number(((g.current_amount / g.target_amount) * 100).toFixed(1)) : 0,
  }))

  const recent = [...periodTxs].sort((a, b) => {
    const cmp = b.date.localeCompare(a.date)
    return cmp !== 0 ? cmp : b.id - a.id
  })

  return {
    period,
    balance,
    total_income,
    total_expense,
    monthly_burn_pred,
    savings_rate,
    runway_months,
    recent,
    categories,
    cashflow,
    monthly_comparison,
    budgets,
    goals,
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
  const [activeTab, setActiveTab] = useState<TabKey>('overview')
  const [period, setPeriod] = useState<PeriodKey>('all')
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('USD')
  const [theme, setTheme] = useState<ThemeMode>('dark')

  const [form, setForm] = useState(emptyTxForm)
  const [editingTxId, setEditingTxId] = useState<number | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)

  const [ruleForm, setRuleForm] = useState({ keyword: '', category: '' })
  const [budgetForm, setBudgetForm] = useState({ category: '', monthly_limit: '' })
  const [goalForm, setGoalForm] = useState({
    name: '',
    target_amount: '',
    current_amount: '',
    target_date: '',
  })
  const [contribAmounts, setContribAmounts] = useState<Record<number, string>>({})
  const [csvText, setCsvText] = useState('')
  const [pwForm, setPwForm] = useState({ current_password: '', new_password: '' })

  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | TxType>('all')
  const [token, setToken] = useState<string | null>(null)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authForm, setAuthForm] = useState({ email: '', password: '' })
  const [showPassword, setShowPassword] = useState(false)
  const [demoMode, setDemoMode] = useState(false)
  const [demoState, setDemoState] = useState<DemoState>(() => createInitialDemoState())

  const isDark = theme === 'dark'
  const fmt = useCallback((n: number) => formatMoney(n, currencyCode), [currencyCode])
  const fmtCompact = useCallback((n: number) => formatCompactMoney(n, currencyCode), [currencyCode])

  const showToast = useCallback((kind: 'success' | 'error', message: string) => {
    setToast({ kind, message })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(timer)
  }, [toast])

  const persistDemoState = useCallback(
    (next: DemoState, targetPeriod?: PeriodKey) => {
      setDemoState(next)
      setDash(computeDemoDashboard(next, targetPeriod ?? period))
      setRules(next.rules)
      try {
        localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // ignore storage quota issues
      }
    },
    [period]
  )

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

  const fetchDashboard = useCallback(
    async (overridePeriod?: PeriodKey) => {
      if (!token) return
      const activePeriod = overridePeriod ?? period
      try {
        setLoading(true)
        const headers: HeadersInit = { Authorization: `Bearer ${token}` }
        const [dashRes, rulesRes] = await Promise.all([
          fetch(`${API_URL}/api/dashboard?period=${activePeriod}`, { headers }),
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
    },
    [token, period, handleLogout, showToast]
  )

  useEffect(() => {
    let active = true
    const hydrate = async () => {
      await Promise.resolve()
      if (!active) return
      const savedCurrency = localStorage.getItem('finance_currency') as CurrencyCode | null
      if (savedCurrency && CURRENCIES.some((c) => c.code === savedCurrency)) {
        setCurrencyCode(savedCurrency)
      }
      const savedTheme = localStorage.getItem('finance_theme') as ThemeMode | null
      if (savedTheme === 'light' || savedTheme === 'dark') {
        setTheme(savedTheme)
      }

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
          if (!parsed.goals) parsed.goals = createInitialDemoState().goals
          setDemoState(parsed)
          setDash(computeDemoDashboard(parsed, 'all'))
          setRules(parsed.rules)
        } catch {
          const fresh = createInitialDemoState()
          setDemoState(fresh)
          setDash(computeDemoDashboard(fresh, 'all'))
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

  const handlePeriodChange = (nextPeriod: PeriodKey) => {
    setPeriod(nextPeriod)
    if (demoMode && !token) {
      setDash(computeDemoDashboard(demoState, nextPeriod))
    } else if (token) {
      void fetchDashboard(nextPeriod)
    }
  }

  const handleCurrencyChange = (nextCurrency: CurrencyCode) => {
    setCurrencyCode(nextCurrency)
    localStorage.setItem('finance_currency', nextCurrency)
  }

  const handleThemeToggle = () => {
    const next: ThemeMode = isDark ? 'light' : 'dark'
    setTheme(next)
    localStorage.setItem('finance_theme', next)
  }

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
      if (!parsed.goals) parsed.goals = createInitialDemoState().goals
      persistDemoState(parsed)
    } catch {
      persistDemoState(createInitialDemoState())
    }
  }

  const handleLoadOrResetDemo = async () => {
    if (demoMode && !token) {
      const fresh = createInitialDemoState()
      persistDemoState(fresh)
      showToast('success', 'Demo data reset to curated 3-month sample.')
      return
    }
    if (!token) return
    try {
      const res = await fetch(`${API_URL}/api/demo/seed`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Could not load demo data'))
      }
      const result: { transactions_added: number; budgets_added: number; goals_added: number } =
        await res.json()
      showToast(
        'success',
        `Loaded ${result.transactions_added} demo transactions, ${result.budgets_added} budgets & ${result.goals_added} goals.`
      )
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not load demo data')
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

  const demoCategorize = useCallback(
    (description: string, customRules: CategoryRule[]) => {
      const descLower = description.toLowerCase()
      const matchedRule = customRules.find((r) => descLower.includes(r.keyword.toLowerCase()))
      if (matchedRule) return matchedRule.category
      const matchedKey = Object.keys(DEFAULT_KEYWORDS).find((k) => descLower.includes(k))
      return matchedKey ? DEFAULT_KEYWORDS[matchedKey] : 'Uncategorized'
    },
    []
  )

  const handleSubmitTransaction = async (e: React.FormEvent) => {
    e.preventDefault()

    const amountNum = Number(form.amount)
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      showToast('error', 'Amount must be greater than zero.')
      return
    }

    if (demoMode && !token) {
      const desc = form.description.trim()
      const category = form.category.trim() || demoCategorize(desc, demoState.rules)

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

  const handleImportCsv = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = csvText.trim()
    if (!trimmed) {
      showToast('error', 'Select a CSV file or paste CSV rows first.')
      return
    }

    if (demoMode && !token) {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim())
      if (lines.length < 2) {
        showToast('error', 'CSV needs a header row and at least one transaction row.')
        return
      }
      const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase())
      let nextId = demoState.nextId
      const added: Tx[] = []
      let skipped = 0
      for (let i = 1; i < Math.min(lines.length, 501); i++) {
        const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
        const row: Record<string, string> = {}
        headers.forEach((h, idx) => {
          row[h] = cols[idx] || ''
        })
        const dateVal = (row.date || '').slice(0, 10)
        const desc = row.description || row.memo || row.name || ''
        const amtRaw = Number((row.amount || '').replace(/[$,]/g, ''))
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal) || !desc || !Number.isFinite(amtRaw) || amtRaw === 0) {
          skipped++
          continue
        }
        const cat = row.category || demoCategorize(desc, demoState.rules)
        const typeRaw = (row.type || row.txn_type || '').toLowerCase()
        const txnType: TxType =
          typeRaw === 'income' || typeRaw === 'credit'
            ? 'income'
            : typeRaw === 'expense' || typeRaw === 'debit' || amtRaw < 0
              ? 'expense'
              : cat.toLowerCase() === 'income'
                ? 'income'
                : 'expense'
        added.push({
          id: nextId++,
          date: dateVal,
          description: desc,
          amount: Number(Math.abs(amtRaw).toFixed(2)),
          category: cat,
          txn_type: txnType,
          merchant: row.merchant || null,
        })
      }
      persistDemoState({
        ...demoState,
        nextId,
        transactions: [...added, ...demoState.transactions],
      })
      setCsvText('')
      showToast('success', `Imported ${added.length} transactions (${skipped} skipped).`)
      return
    }

    try {
      const res = await fetch(`${API_URL}/api/transactions/import`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ csv_text: trimmed }),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'CSV import failed'))
      }
      const result: { imported: number; skipped: number; errors: string[] } = await res.json()
      setCsvText('')
      showToast(
        result.imported > 0 ? 'success' : 'error',
        `Imported ${result.imported} transaction${result.imported === 1 ? '' : 's'}${
          result.skipped ? ` (${result.skipped} skipped)` : ''
        }.`
      )
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'CSV import failed')
    }
  }

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 512_000) {
      showToast('error', 'CSV file must be smaller than 500 KB.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result)
        showToast('success', `Loaded ${file.name}. Click Import CSV to save.`)
      }
    }
    reader.readAsText(file)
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

  const handleApplyRules = async () => {
    if (demoMode && !token) {
      let updated = 0
      const nextTxs = demoState.transactions.map((t) => {
        if (!t.category || t.category === 'Uncategorized') {
          const cat = demoCategorize(t.description, demoState.rules)
          if (cat !== (t.category || 'Uncategorized')) {
            updated++
            return { ...t, category: cat }
          }
        }
        return t
      })
      persistDemoState({ ...demoState, transactions: nextTxs })
      showToast('success', `Updated ${updated} uncategorized transaction${updated === 1 ? '' : 's'}.`)
      return
    }

    try {
      const res = await fetch(`${API_URL}/api/category-rules/apply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ only_uncategorized: true }),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Could not apply rules'))
      }
      const data: { updated: number } = await res.json()
      showToast(
        'success',
        `Updated ${data.updated} uncategorized transaction${data.updated === 1 ? '' : 's'}.`
      )
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not apply rules')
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

  const handleAddGoal = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = goalForm.name.trim()
    const targetNum = Number(goalForm.target_amount)
    const currentNum = goalForm.current_amount ? Number(goalForm.current_amount) : 0
    if (!name || !Number.isFinite(targetNum) || targetNum <= 0) {
      showToast('error', 'Goal target must be greater than zero.')
      return
    }
    if (!Number.isFinite(currentNum) || currentNum < 0) {
      showToast('error', 'Starting amount cannot be negative.')
      return
    }

    if (demoMode && !token) {
      persistDemoState({
        ...demoState,
        nextId: demoState.nextId + 1,
        goals: [
          {
            id: demoState.nextId,
            name,
            target_amount: Number(targetNum.toFixed(2)),
            current_amount: Number(currentNum.toFixed(2)),
            target_date: goalForm.target_date || null,
          },
          ...(demoState.goals || []),
        ],
      })
      setGoalForm({ name: '', target_amount: '', current_amount: '', target_date: '' })
      showToast('success', 'Savings goal created locally.')
      return
    }

    try {
      const res = await fetch(`${API_URL}/api/goals`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name,
          target_amount: Number(targetNum.toFixed(2)),
          current_amount: Number(currentNum.toFixed(2)),
          target_date: goalForm.target_date || null,
        }),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to create goal'))
      }
      setGoalForm({ name: '', target_amount: '', current_amount: '', target_date: '' })
      showToast('success', 'Savings goal created.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create goal')
    }
  }

  const handleContributeGoal = async (goalId: number) => {
    const raw = contribAmounts[goalId] || '100'
    const amount = Number(raw)
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('error', 'Contribution must be greater than zero.')
      return
    }

    if (demoMode && !token) {
      persistDemoState({
        ...demoState,
        goals: (demoState.goals || []).map((g) =>
          g.id === goalId
            ? { ...g, current_amount: Number((g.current_amount + amount).toFixed(2)) }
            : g
        ),
      })
      setContribAmounts((prev) => ({ ...prev, [goalId]: '' }))
      showToast('success', `Added ${fmt(amount)} toward goal.`)
      return
    }

    try {
      const res = await fetch(`${API_URL}/api/goals/${goalId}/contribute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amount: Number(amount.toFixed(2)) }),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Could not contribute to goal'))
      }
      setContribAmounts((prev) => ({ ...prev, [goalId]: '' }))
      showToast('success', `Added ${fmt(amount)} toward goal.`)
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not contribute to goal')
    }
  }

  const handleDeleteGoal = async (goalId: number) => {
    if (demoMode && !token) {
      persistDemoState({
        ...demoState,
        goals: (demoState.goals || []).filter((g) => g.id !== goalId),
      })
      showToast('success', 'Goal removed.')
      return
    }
    try {
      const res = await fetch(`${API_URL}/api/goals/${goalId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to delete goal'))
      }
      showToast('success', 'Goal removed.')
      await fetchDashboard()
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete goal')
    }
  }

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!token) return
    if (pwForm.new_password.length < 8 || !/[a-zA-Z]/.test(pwForm.new_password) || !/\d/.test(pwForm.new_password)) {
      showToast('error', 'New password must be at least 8 characters with letters and numbers.')
      return
    }
    try {
      const res = await fetch(`${API_URL}/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(pwForm),
      })
      if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Failed to update password'))
      }
      setPwForm({ current_password: '', new_password: '' })
      showToast('success', 'Password updated successfully.')
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update password')
    }
  }

  const handleExportCsv = async () => {
    try {
      let csvOut = ''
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
        csvOut = [header, ...lines].join('\n')
      } else {
        const res = await fetch(`${API_URL}/api/transactions/export`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!res.ok) {
          throw new Error(await extractErrorMessage(res, 'Failed to export CSV'))
        }
        csvOut = await res.text()
      }

      const blob = new Blob([csvOut], { type: 'text/csv;charset=utf-8;' })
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
  const monthlySeries = useMemo(() => dash?.monthly_comparison || [], [dash])
  const budgetsList = useMemo(() => dash?.budgets || [], [dash])
  const goalsList = useMemo(() => dash?.goals || [], [dash])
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

  // Theme-aware classes
  const pageBg = isDark ? 'bg-slate-950 text-slate-50' : 'bg-slate-50 text-slate-900'
  const cardCls = isDark
    ? 'bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg shadow-emerald-500/5'
    : 'bg-white border border-slate-200 rounded-xl p-4 shadow-sm'
  const inputCls = isDark
    ? 'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400'
    : 'w-full rounded-lg bg-slate-50 border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600'
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500'
  const subText = isDark ? 'text-slate-300' : 'text-slate-600'
  const chartGridStroke = isDark ? '#1f2937' : '#e2e8f0'
  const chartAxisStroke = isDark ? '#94a3b8' : '#64748b'
  const tooltipStyle = isDark
    ? { backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '0.5rem', color: '#f8fafc' }
    : { backgroundColor: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '0.5rem', color: '#0f172a' }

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
              Track income and expenses, import CSV statements, set monthly budgets and savings
              goals, and monitor your 30-day rolling burn forecast.
            </p>
            <ul className="space-y-2 text-slate-200 text-sm">
              <li>- Strict per-user data isolation with JWT authentication</li>
              <li>- Multi-currency support, savings goals, budgets &amp; CSV import/export</li>
              <li>- 30-day burn forecast, savings rate &amp; monthly comparisons</li>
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
                  placeholder={
                    authMode === 'register' ? 'Min 8 chars, letters & numbers' : 'Enter your password'
                  }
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
            <div className="mt-4 pt-4 border-t border-slate-800 space-y-2">
              <button
                type="button"
                onClick={handleStartDemo}
                className="w-full border border-emerald-500/60 bg-emerald-500/10 text-emerald-300 font-medium rounded-lg py-2.5 text-sm hover:bg-emerald-500 hover:text-slate-950 transition"
              >
                Launch Interactive Demo (No Login Required)
              </button>
              <p className="text-[11px] text-center text-slate-400">
                Includes sample 3-month cashflow, budgets &amp; savings goals &middot; Stays 100% in
                your browser
              </p>
            </div>
          </div>
        </main>
        <Footer isDark />
      </div>
    )
  }

  const transactionFormCard = (
    <div className={cardCls}>
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-semibold text-lg">
          {editingTxId !== null ? 'Edit transaction' : 'Add transaction'}
        </h2>
        {editingTxId !== null && (
          <button
            type="button"
            onClick={handleCancelEdit}
            className={`text-xs ${mutedText} hover:text-emerald-400`}
          >
            Cancel edit
          </button>
        )}
      </div>
      <form className="space-y-3" onSubmit={handleSubmitTransaction}>
        <div className="space-y-1">
          <label className={`text-sm ${subText}`}>Date</label>
          <input
            type="date"
            className={inputCls}
            value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
            required
          />
        </div>
        <div className="space-y-1">
          <label className={`text-sm ${subText}`}>Description</label>
          <input
            className={inputCls}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="e.g. Coffee at Blue Bottle"
            maxLength={200}
            required
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className={`text-sm ${subText}`}>Amount ({currencyCode})</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              className={inputCls}
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              placeholder="0.00"
              required
            />
          </div>
          <div className="space-y-1">
            <label className={`text-sm ${subText}`}>Type</label>
            <select
              className={inputCls}
              value={form.txn_type}
              onChange={(e) => setForm({ ...form, txn_type: e.target.value as TxType })}
            >
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
          </div>
        </div>
        <div className="space-y-1">
          <label className={`text-sm ${subText}`}>Merchant (optional)</label>
          <input
            className={inputCls}
            value={form.merchant}
            onChange={(e) => setForm({ ...form, merchant: e.target.value })}
            placeholder="Starbucks"
            maxLength={100}
          />
        </div>
        <div className="space-y-1">
          <label className={`text-sm ${subText}`}>Category (optional)</label>
          <input
            list="finance-category-suggestions"
            className={inputCls}
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
            placeholder="Auto-categorized if left blank"
            maxLength={100}
          />
        </div>
        <button
          type="submit"
          className="w-full bg-gradient-to-r from-emerald-400 to-cyan-400 text-slate-950 font-semibold rounded-lg py-2 shadow-lg shadow-emerald-500/20 hover:opacity-95 transition"
        >
          {editingTxId !== null ? 'Update transaction' : 'Save transaction'}
        </button>
      </form>
    </div>
  )

  return (
    <div className={`min-h-screen flex flex-col justify-between transition-colors ${pageBg}`}>
      {toast && (
        <div
          role={toast.kind === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-5 right-5 z-50 max-w-sm rounded-xl px-4 py-3 text-sm shadow-2xl border backdrop-blur flex items-center gap-3 ${
            toast.kind === 'error'
              ? 'bg-rose-950/95 border-rose-700 text-rose-100'
              : 'bg-emerald-950/95 border-emerald-700 text-emerald-100'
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

      <div className="max-w-6xl w-full mx-auto px-4 py-8">
        <header className="flex flex-col gap-5 mb-6">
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
                <p className="text-xs uppercase tracking-[0.2em] text-emerald-400 font-semibold">
                  Finance App
                </p>
                <h1 className="text-2xl md:text-3xl font-bold">
                  Personal Finance &amp; Budgeting Dashboard
                </h1>
              </div>
            </div>

            <div className="flex flex-col items-end gap-2">
              <p className={`text-xs ${subText}`}>
                {token
                  ? `Signed in as ${userEmail}`
                  : 'Local Demo Mode (saved only in this browser)'}
              </p>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <select
                  aria-label="Display currency"
                  value={currencyCode}
                  onChange={(e) => handleCurrencyChange(e.target.value as CurrencyCode)}
                  className={`text-xs rounded-md px-2 py-1 border ${
                    isDark
                      ? 'bg-slate-900 border-slate-700 text-slate-200'
                      : 'bg-white border-slate-300 text-slate-800'
                  }`}
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleThemeToggle}
                  className={`text-xs px-2.5 py-1 rounded-md border transition ${
                    isDark
                      ? 'border-slate-700 text-slate-200 hover:border-emerald-400'
                      : 'border-slate-300 text-slate-700 hover:border-emerald-600'
                  }`}
                >
                  {isDark ? 'Light Mode' : 'Dark Mode'}
                </button>
                <button
                  type="button"
                  onClick={handleLoadOrResetDemo}
                  className={`text-xs px-2.5 py-1 rounded-md border transition ${
                    isDark
                      ? 'border-cyan-500/50 text-cyan-300 hover:bg-cyan-400 hover:text-slate-950'
                      : 'border-cyan-600/50 text-cyan-700 hover:bg-cyan-600 hover:text-white'
                  }`}
                >
                  {token ? 'Load Demo Data' : 'Reset Demo'}
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className={`text-xs px-2.5 py-1 rounded-md border transition ${
                    isDark
                      ? 'border-slate-700 text-slate-200 hover:border-emerald-400'
                      : 'border-slate-300 text-slate-700 hover:border-emerald-600'
                  }`}
                >
                  Export CSV
                </button>
                <button
                  type="button"
                  className="text-xs px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 font-medium transition"
                  onClick={handleLogout}
                >
                  {token ? 'Logout' : 'Sign in / Register'}
                </button>
              </div>
            </div>
          </div>

          {/* Navigation Tabs & Date Range Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3 border-slate-800/60">
            <nav className="flex items-center gap-2" aria-label="Dashboard sections">
              {(
                [
                  { key: 'overview', label: 'Overview' },
                  { key: 'transactions', label: 'Transactions & Import' },
                  { key: 'planning', label: 'Budgets, Goals & Rules' },
                ] as Array<{ key: TabKey; label: string }>
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition ${
                    activeTab === tab.key
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : isDark
                        ? 'text-slate-300 hover:bg-slate-800'
                        : 'text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>

            <div className="flex items-center gap-1 rounded-lg p-1 border border-slate-800/60">
              {PERIOD_OPTIONS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => handlePeriodChange(p.key)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                    period === p.key
                      ? 'bg-cyan-400 text-slate-950'
                      : isDark
                        ? 'text-slate-300 hover:bg-slate-800'
                        : 'text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </header>

        {/* KPI Strip + Insights */}
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <MetricCard
            title="Balance"
            value={dash ? fmt(dash.balance) : '—'}
            accent="emerald"
            loading={loading}
            isDark={isDark}
          />
          <MetricCard
            title="Income"
            value={dash ? fmt(dash.total_income) : '—'}
            accent="cyan"
            loading={loading}
            isDark={isDark}
          />
          <MetricCard
            title="Expenses"
            value={dash ? fmt(dash.total_expense) : '—'}
            accent="rose"
            loading={loading}
            isDark={isDark}
          />
          <MetricCard
            title="30-day burn"
            value={dash ? fmt(dash.monthly_burn_pred) : '—'}
            accent="amber"
            loading={loading}
            isDark={isDark}
          />
          <MetricCard
            title="Savings rate"
            value={
              dash && dash.savings_rate != null ? `${dash.savings_rate.toFixed(1)}%` : '—'
            }
            accent="emerald"
            loading={loading}
            isDark={isDark}
          />
          <MetricCard
            title="Est. runway"
            value={
              dash && dash.runway_months != null ? `${dash.runway_months.toFixed(1)} mo` : '—'
            }
            accent="cyan"
            loading={loading}
            isDark={isDark}
          />
        </section>

        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <section className="mt-6 grid gap-6 lg:grid-cols-3 items-start">
            <div className="lg:col-span-2 space-y-6">
              <div className={cardCls}>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold text-lg">Net cashflow</h2>
                  {loading && <span className={`text-xs ${mutedText}`}>Updating...</span>}
                </div>
                <div className="h-64">
                  {cashflowSeries.length === 0 ? (
                    <p className={`text-sm ${mutedText}`}>Add transactions to visualize cashflow trends.</p>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={cashflowSeries}>
                        <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
                        <XAxis dataKey="date" stroke={chartAxisStroke} fontSize={12} />
                        <YAxis
                          stroke={chartAxisStroke}
                          fontSize={12}
                          tickFormatter={(v) => fmtCompact(Number(v))}
                        />
                        <Tooltip
                          contentStyle={tooltipStyle}
                          formatter={(value, name) => [
                            fmt(Number(value)),
                            String(name).charAt(0).toUpperCase() + String(name).slice(1),
                          ]}
                        />
                        <Legend wrapperStyle={{ fontSize: '12px' }} />
                        <Line type="linear" dataKey="net" name="Net" stroke="#34d399" strokeWidth={2} dot={{ r: 3 }} />
                        <Line type="linear" dataKey="expense" name="Expense" stroke="#fb7185" strokeWidth={1.75} dot={{ r: 3 }} />
                        <Line type="linear" dataKey="income" name="Income" stroke="#38bdf8" strokeWidth={1.75} dot={{ r: 3 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>

              <div className="grid gap-6 md:grid-cols-2">
                <div className={cardCls}>
                  <h2 className="font-semibold text-lg mb-3">Monthly Income vs. Expenses</h2>
                  <div className="h-60">
                    {monthlySeries.length === 0 ? (
                      <p className={`text-sm ${mutedText}`}>No monthly history yet.</p>
                    ) : (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={monthlySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
                          <XAxis dataKey="month" stroke={chartAxisStroke} fontSize={12} />
                          <YAxis
                            stroke={chartAxisStroke}
                            fontSize={12}
                            tickFormatter={(v) => fmtCompact(Number(v))}
                          />
                          <Tooltip
                            cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                            contentStyle={tooltipStyle}
                            formatter={(value, name) => [fmt(Number(value)), String(name)]}
                          />
                          <Legend wrapperStyle={{ fontSize: '12px' }} />
                          <Bar dataKey="income" name="Income" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="expense" name="Expenses" fill="#fb7185" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </div>

                <div className={cardCls}>
                  <h2 className="font-semibold text-lg mb-3">Category breakdown</h2>
                  <div className="h-60">
                    {totalByCategory.length === 0 ? (
                      <p className={`text-sm ${mutedText}`}>No expenses in this period.</p>
                    ) : (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={totalByCategory} layout="vertical" margin={{ left: 10 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
                          <XAxis
                            type="number"
                            stroke={chartAxisStroke}
                            fontSize={12}
                            tickFormatter={(v) => fmtCompact(Number(v))}
                          />
                          <YAxis
                            dataKey="name"
                            type="category"
                            stroke={chartAxisStroke}
                            fontSize={12}
                            width={90}
                          />
                          <Tooltip
                            cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                            contentStyle={tooltipStyle}
                            formatter={(value) => [fmt(Number(value)), 'Spent']}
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
              </div>

              <div className={cardCls}>
                <h2 className="font-semibold text-lg mb-3">Spending by category</h2>
                <div className="space-y-3">
                  {totalByCategory.length === 0 && (
                    <p className={`text-sm ${mutedText}`}>No expenses in this period.</p>
                  )}
                  {totalByCategory.map((c) => {
                    const pct =
                      totalCategorySpend > 0
                        ? Math.min(100, Math.round((c.total / totalCategorySpend) * 100))
                        : 0
                    return (
                      <div key={c.name}>
                        <div className={`flex justify-between text-sm ${subText}`}>
                          <span>{c.name}</span>
                          <span>
                            {fmt(c.total)} <span className={`text-xs ${mutedText}`}>({pct}%)</span>
                          </span>
                        </div>
                        <div
                          className={`w-full h-2 rounded-full mt-1 ${
                            isDark ? 'bg-slate-800' : 'bg-slate-200'
                          }`}
                        >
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
            </div>

            <div className="space-y-6">
              {transactionFormCard}

              <div className={cardCls}>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold text-lg">Savings goals</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('planning')}
                    className="text-xs text-emerald-400 hover:underline"
                  >
                    Manage &rarr;
                  </button>
                </div>
                {goalsList.length === 0 ? (
                  <p className={`text-sm ${mutedText}`}>
                    No savings goals yet. Set a target in Budgets, Goals &amp; Rules.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {goalsList.slice(0, 3).map((g) => (
                      <div key={g.id} className="space-y-1">
                        <div className="flex justify-between text-sm">
                          <span className="font-medium">{g.name}</span>
                          <span className={`text-xs ${subText}`}>
                            {Math.round(g.percent_complete)}%
                          </span>
                        </div>
                        <div
                          className={`w-full h-2 rounded-full overflow-hidden ${
                            isDark ? 'bg-slate-800' : 'bg-slate-200'
                          }`}
                        >
                          <div
                            className="h-2 rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400"
                            style={{ width: `${Math.min(100, g.percent_complete)}%` }}
                          />
                        </div>
                        <p className={`text-xs ${mutedText}`}>
                          {fmt(g.current_amount)} of {fmt(g.target_amount)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* TAB 2: TRANSACTIONS & CSV IMPORT */}
        {activeTab === 'transactions' && (
          <section className="mt-6 grid gap-6 lg:grid-cols-3 items-start">
            <div className={`lg:col-span-2 ${cardCls}`}>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h2 className="font-semibold text-lg">Recent activity</h2>
                <div className="flex items-center gap-2">
                  <input
                    type="search"
                    placeholder="Search transactions..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className={`w-52 rounded-lg border px-3 py-1.5 text-xs focus:outline-none focus:border-emerald-400 ${
                      isDark
                        ? 'bg-slate-800 border-slate-700 text-slate-100'
                        : 'bg-slate-50 border-slate-300 text-slate-900'
                    }`}
                  />
                  <select
                    aria-label="Filter by transaction type"
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value as 'all' | TxType)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                      isDark
                        ? 'bg-slate-800 border-slate-700 text-slate-100'
                        : 'bg-slate-50 border-slate-300 text-slate-900'
                    }`}
                  >
                    <option value="all">All</option>
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                  </select>
                </div>
              </div>
              <div className="overflow-auto">
                <table className="w-full text-sm">
                  <thead className={`text-left ${mutedText}`}>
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
                  <tbody className={`divide-y ${isDark ? 'divide-slate-800' : 'divide-slate-200'}`}>
                    {filteredRecent.length ? (
                      filteredRecent.map((t) => (
                        <tr
                          key={t.id}
                          className={
                            editingTxId === t.id
                              ? isDark
                                ? 'bg-slate-800/60'
                                : 'bg-emerald-50'
                              : undefined
                          }
                        >
                          <td className="py-2.5 pr-3 whitespace-nowrap">{t.date}</td>
                          <td className="py-2.5 pr-3">{t.description}</td>
                          <td className={`py-2.5 pr-3 ${mutedText}`}>{t.merchant || '—'}</td>
                          <td className="py-2.5 pr-3 capitalize">{t.txn_type}</td>
                          <td
                            className={`py-2.5 pr-6 text-right font-medium whitespace-nowrap ${
                              t.txn_type === 'expense' ? 'text-rose-400' : 'text-emerald-400'
                            }`}
                          >
                            {t.txn_type === 'expense' ? '-' : '+'}
                            {fmt(t.amount)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={`inline-block rounded-md px-2 py-0.5 text-xs ${
                                isDark
                                  ? 'bg-slate-800 text-slate-200'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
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
                                  className={`text-xs ${mutedText} hover:underline`}
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(t)}
                                  className="text-xs text-cyan-400 hover:underline"
                                  aria-label={`Edit ${t.description}`}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(t.id)}
                                  className={`text-xs ${mutedText} hover:text-rose-400`}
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
                        <td className={`py-6 text-center ${mutedText}`} colSpan={7}>
                          {hasFilters
                            ? 'No transactions match your current filter.'
                            : 'No transactions in this period — add one on the right or import a CSV.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-6">
              {transactionFormCard}

              <div className={cardCls}>
                <h2 className="font-semibold text-lg mb-2">Bulk CSV import</h2>
                <p className={`text-xs ${mutedText} mb-3`}>
                  Upload a bank CSV or paste rows with headers:{' '}
                  <code>date,description,amount,merchant,category,type</code>
                </p>
                <form className="space-y-3" onSubmit={handleImportCsv}>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileUpload}
                    className={`block w-full text-xs ${subText}`}
                  />
                  <textarea
                    rows={4}
                    className={inputCls}
                    placeholder={'date,description,amount\n2026-12-30,Coffee Shop,6.50'}
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="w-full bg-slate-800 border border-cyan-500/50 text-cyan-300 hover:bg-cyan-400 hover:text-slate-950 font-semibold rounded-lg py-2 text-sm transition"
                  >
                    Import CSV transactions
                  </button>
                </form>
              </div>
            </div>
          </section>
        )}

        {/* TAB 3: BUDGETS, GOALS & RULES */}
        {activeTab === 'planning' && (
          <section className="mt-6 grid gap-6 lg:grid-cols-2 items-start">
            <div className="space-y-6">
              {/* Monthly Budgets */}
              <div className={cardCls}>
                <h2 className="font-semibold text-lg mb-3">Monthly category budgets</h2>
                <div className="space-y-3 mb-4">
                  {budgetsList.length === 0 && (
                    <p className={`text-sm ${mutedText}`}>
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
                          <span className="font-medium">{b.category}</span>
                          <div className="flex items-center gap-3">
                            <span className={`text-xs ${subText}`}>
                              {fmt(b.spent_30d)} / {fmt(b.monthly_limit)} ({Math.round(b.percent_used)}%)
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteBudget(b.id)}
                              className={`text-xs ${mutedText} hover:text-rose-400`}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                        <div
                          className={`w-full h-2 rounded-full overflow-hidden ${
                            isDark ? 'bg-slate-800' : 'bg-slate-200'
                          }`}
                        >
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
                    className={inputCls}
                    placeholder="Category (e.g. Food)"
                    value={budgetForm.category}
                    onChange={(e) => setBudgetForm({ ...budgetForm, category: e.target.value })}
                    required
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    className={inputCls}
                    placeholder={`Limit (${currencyCode})`}
                    value={budgetForm.monthly_limit}
                    onChange={(e) =>
                      setBudgetForm({ ...budgetForm, monthly_limit: e.target.value })
                    }
                    required
                  />
                  <button
                    type="submit"
                    className="bg-emerald-500 text-slate-950 hover:opacity-95 font-semibold rounded-lg py-2 text-sm transition"
                  >
                    Save budget
                  </button>
                </form>
              </div>

              {/* Savings Goals */}
              <div className={cardCls}>
                <h2 className="font-semibold text-lg mb-3">Savings goals</h2>
                <div className="space-y-4 mb-5">
                  {goalsList.length === 0 && (
                    <p className={`text-sm ${mutedText}`}>
                      Create a savings goal to track emergency funds, purchases, or travel.
                    </p>
                  )}
                  {goalsList.map((g) => (
                    <div
                      key={g.id}
                      className={`rounded-lg p-3 border space-y-2 ${
                        isDark ? 'bg-slate-950/60 border-slate-800' : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="font-medium text-sm">{g.name}</p>
                          <p className={`text-xs ${mutedText}`}>
                            {fmt(g.current_amount)} of {fmt(g.target_amount)} (
                            {Math.round(g.percent_complete)}%)
                            {g.target_date ? ` · Target ${g.target_date}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteGoal(g.id)}
                          className={`text-xs ${mutedText} hover:text-rose-400`}
                        >
                          Remove
                        </button>
                      </div>
                      <div
                        className={`w-full h-2 rounded-full overflow-hidden ${
                          isDark ? 'bg-slate-800' : 'bg-slate-200'
                        }`}
                      >
                        <div
                          className="h-2 rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400"
                          style={{ width: `${Math.min(100, g.percent_complete)}%` }}
                        />
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          placeholder="100.00"
                          value={contribAmounts[g.id] ?? ''}
                          onChange={(e) =>
                            setContribAmounts((prev) => ({ ...prev, [g.id]: e.target.value }))
                          }
                          className={`w-32 rounded-md border px-2 py-1 text-xs ${
                            isDark
                              ? 'bg-slate-800 border-slate-700 text-slate-100'
                              : 'bg-white border-slate-300 text-slate-900'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => handleContributeGoal(g.id)}
                          className="text-xs px-3 py-1 rounded-md bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500 hover:text-slate-950 font-medium transition"
                        >
                          + Contribute
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <form className="grid sm:grid-cols-2 gap-2" onSubmit={handleAddGoal}>
                  <input
                    className={inputCls}
                    placeholder="Goal name (e.g. Emergency Fund)"
                    value={goalForm.name}
                    onChange={(e) => setGoalForm({ ...goalForm, name: e.target.value })}
                    required
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    className={inputCls}
                    placeholder={`Target amount (${currencyCode})`}
                    value={goalForm.target_amount}
                    onChange={(e) => setGoalForm({ ...goalForm, target_amount: e.target.value })}
                    required
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className={inputCls}
                    placeholder="Starting saved (optional)"
                    value={goalForm.current_amount}
                    onChange={(e) => setGoalForm({ ...goalForm, current_amount: e.target.value })}
                  />
                  <input
                    type="date"
                    aria-label="Target date (optional)"
                    className={inputCls}
                    value={goalForm.target_date}
                    onChange={(e) => setGoalForm({ ...goalForm, target_date: e.target.value })}
                  />
                  <button
                    type="submit"
                    className="sm:col-span-2 bg-gradient-to-r from-emerald-400 to-cyan-400 text-slate-950 font-semibold rounded-lg py-2 text-sm transition"
                  >
                    Create savings goal
                  </button>
                </form>
              </div>
            </div>

            <div className="space-y-6">
              {/* Auto-categorization Rules */}
              <div className={cardCls}>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h2 className="font-semibold text-lg">Auto-categorization rules</h2>
                  <button
                    type="button"
                    onClick={handleApplyRules}
                    className="text-xs px-2.5 py-1 rounded-md border border-cyan-500/50 text-cyan-400 hover:bg-cyan-400 hover:text-slate-950 transition"
                  >
                    Apply to existing
                  </button>
                </div>
                <p className={`text-xs ${mutedText} mb-3`}>
                  Map keywords in descriptions to categories automatically.
                </p>
                <form className="space-y-3" onSubmit={handleAddRule}>
                  <div className="space-y-1">
                    <label className={`text-sm ${subText}`}>Keyword</label>
                    <input
                      className={inputCls}
                      value={ruleForm.keyword}
                      onChange={(e) => setRuleForm({ ...ruleForm, keyword: e.target.value })}
                      placeholder="e.g. trader joes"
                      maxLength={100}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={`text-sm ${subText}`}>Category</label>
                    <input
                      list="finance-category-suggestions"
                      className={inputCls}
                      value={ruleForm.category}
                      onChange={(e) => setRuleForm({ ...ruleForm, category: e.target.value })}
                      placeholder="Food, Transport, Income..."
                      maxLength={100}
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 font-semibold rounded-lg py-2 text-sm transition"
                  >
                    Save rule
                  </button>
                </form>

                {rules.length > 0 && (
                  <ul
                    className={`mt-4 space-y-2 border-t pt-3 text-xs ${
                      isDark ? 'border-slate-800' : 'border-slate-200'
                    }`}
                  >
                    {rules.map((r) => (
                      <li key={r.id} className={`flex items-center justify-between ${subText}`}>
                        <span>
                          <code className="text-emerald-400">{r.keyword}</code> &rarr; {r.category}
                        </span>
                        {r.scope === 'mine' && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRule(r.id)}
                            className={`${mutedText} hover:text-rose-400`}
                          >
                            Remove
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Account Security (Change Password) */}
              {token && (
                <div className={cardCls}>
                  <h2 className="font-semibold text-lg mb-2">Account security</h2>
                  <p className={`text-xs ${mutedText} mb-3`}>
                    Update your password for <strong>{userEmail}</strong>.
                  </p>
                  <form className="space-y-3" onSubmit={handleChangePassword}>
                    <input
                      type="password"
                      placeholder="Current password"
                      className={inputCls}
                      value={pwForm.current_password}
                      onChange={(e) =>
                        setPwForm({ ...pwForm, current_password: e.target.value })
                      }
                      required
                    />
                    <input
                      type="password"
                      placeholder="New password (min 8 chars, letters & numbers)"
                      minLength={8}
                      className={inputCls}
                      value={pwForm.new_password}
                      onChange={(e) => setPwForm({ ...pwForm, new_password: e.target.value })}
                      required
                    />
                    <button
                      type="submit"
                      className="w-full bg-slate-800 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-500 hover:text-slate-950 font-semibold rounded-lg py-2 text-sm transition"
                    >
                      Change password
                    </button>
                  </form>
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      <Footer isDark={isDark} />
    </div>
  )
}

function MetricCard({
  title,
  value,
  accent,
  loading,
  isDark,
}: {
  title: string
  value: string
  accent: 'emerald' | 'cyan' | 'rose' | 'amber'
  loading?: boolean
  isDark: boolean
}) {
  const ring = {
    emerald: 'from-emerald-400 to-cyan-400',
    cyan: 'from-cyan-400 to-sky-400',
    rose: 'from-rose-400 to-orange-400',
    amber: 'from-amber-300 to-lime-300',
  }[accent]

  return (
    <div
      className={`rounded-xl p-4 border ${
        isDark
          ? 'bg-slate-900 border-slate-800 shadow-lg shadow-emerald-500/5'
          : 'bg-white border-slate-200 shadow-sm'
      }`}
    >
      <p className={`text-xs uppercase tracking-wide ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
        {title}
      </p>
      <p className="mt-2 text-xl font-semibold truncate">{loading ? 'Loading...' : value}</p>
      <div className={`mt-3 h-1 w-14 rounded-full bg-gradient-to-r ${ring}`} />
    </div>
  )
}

function Footer({ isDark }: { isDark: boolean }) {
  return (
    <footer
      className={`border-t py-5 px-4 text-center text-xs ${
        isDark ? 'border-slate-900 text-slate-500' : 'border-slate-200 text-slate-500'
      }`}
    >
      Finance App &middot; Informational personal budgeting tool only — not financial, tax, or
      investment advice &middot; MIT License
    </footer>
  )
}
