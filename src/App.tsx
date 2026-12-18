import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { Button } from './components/ui'
import { useAuth } from './lib/auth'
import { demo, exitDemo, supabase } from './lib/supabase'
import ApplicationDetail from './pages/ApplicationDetail'
import Dashboard from './pages/Dashboard'
import GoogleCallback from './pages/GoogleCallback'
import Login from './pages/Login'
import Settings from './pages/Settings'

const nav = ({ isActive }: { isActive: boolean }) => (isActive ? 'font-semibold' : 'text-muted hover:text-ink')

export default function App() {
  const { session, loading } = useAuth()
  if (loading) return <p className="p-8 text-muted">Loading…</p>
  if (!session) return <Login />
  return (
    <BrowserRouter>
      {demo && (
        <div className="bg-accent px-4 py-2 text-center text-sm text-white">
          Demo mode: fictional sample data. Nothing you change is saved.{' '}
          <button type="button" className="underline" onClick={exitDemo}>Leave demo</button>
        </div>
      )}
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3 text-sm">
          <span className="text-base font-semibold">JobTrail</span>
          <nav className="flex gap-4"><NavLink to="/" end className={nav}>Dashboard</NavLink><NavLink to="/settings" className={nav}>Settings</NavLink></nav>
          <Button variant="outline" className="ml-auto" onClick={() => supabase.auth.signOut()}>{demo ? 'Leave demo' : 'Sign out'}</Button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/applications/:id" element={<ApplicationDetail />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/oauth/google" element={<GoogleCallback />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </BrowserRouter>
  )
}
