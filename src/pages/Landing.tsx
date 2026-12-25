/** What a visitor sees before logging in. Plain links: the demo switch is read when the page loads. */
export default function Landing() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-6 p-6 text-center">
      <h1 className="text-3xl font-semibold">JobTrail</h1>
      <p className="text-muted">JobTrail finds the job emails in your Gmail, with read-only access, and shows every application, its status and its deadlines in one place.</p>
      <a href="/?demo" className="rounded-md bg-accent px-6 py-3 font-medium text-white transition duration-150 hover:opacity-90 active:scale-[0.97]">Try the demo</a>
      <a href="/login" className="p-2 text-sm text-muted underline">Log in</a>
    </main>
  )
}
