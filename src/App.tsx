import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { Alert, Button, ListSkeleton } from './components/ui'
import { useAuth } from './lib/auth'
import { setNotice, useCounts, useNotice, withCount } from './lib/store'
import { demo, exitDemo, supabase } from './lib/supabase'
import ApplicationDetail from './pages/ApplicationDetail'
import Dashboard from './pages/Dashboard'
import GoogleCallback from './pages/GoogleCallback'
import Landing from './pages/Landing'
import Login from './pages/Login'
import Settings from './pages/Settings'

const nav = ({ isActive }: { isActive: boolean }) => `transition-colors duration-150 ${isActive ? 'font-semibold' : 'text-muted hover:text-ink'}`

function Nav() {
  const { applications, review, duplicates, suggestions } = useCounts()
  return (
    <nav className="flex flex-wrap gap-x-4 gap-y-1">
      <NavLink to="/" end className={nav}>{withCount('Applications', applications)}</NavLink>
      <NavLink to="/review" className={nav}>{withCount('Needs review', review)}</NavLink>
      <NavLink to="/duplicates" className={nav}>{withCount('Possible duplicates', duplicates)}</NavLink>
      <NavLink to="/suggestions" className={nav}>{withCount('Suggested changes', suggestions)}</NavLink>
      <NavLink to="/settings" className={nav}>Settings</NavLink>
    </nav>
  )
}

/** A short message on any page, mostly that a change could not be saved. */
function Notice() {
  const notice = useNotice()
  if (!notice) return null
  return (
    <div className="fixed inset-x-4 bottom-4 z-10 mx-auto max-w-xl rounded-md bg-surface shadow-lg">
      <Alert tone={notice.tone}>
        <span className="flex items-center gap-3">
          <span className="flex-1">{notice.text}</span>
          <button type="button" className="underline" onClick={() => setNotice(null)}>Close</button>
        </span>
      </Alert>
    </div>
  )
}

export default function App() {
  const { session, loading } = useAuth()
  if (loading) return <div className="mx-auto max-w-6xl p-4 pt-20"><ListSkeleton /></div>
  // A direct link to a page asks for the login and then opens that page.
  if (!session) return window.location.pathname === '/' ? <Landing /> : <Login />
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
          <Nav />
          <Button variant="outline" className="ml-auto" onClick={() => supabase.auth.signOut()}>{demo ? 'Leave demo' : 'Sign out'}</Button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4">
        <Routes>
          <Route path="/" element={<Dashboard tab="applications" />} />
          <Route path="/review" element={<Dashboard tab="review" />} />
          <Route path="/duplicates" element={<Dashboard tab="duplicates" />} />
          <Route path="/suggestions" element={<Dashboard tab="suggestions" />} />
          <Route path="/ignored" element={<Dashboard tab="ignored" />} />
          <Route path="/applications/:id" element={<ApplicationDetail />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/oauth/google" element={<GoogleCallback />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <Notice />
    </BrowserRouter>
  )
}
