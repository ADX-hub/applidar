import dark from '../assets/demo-dark.webp'
import light from '../assets/demo-light.webp'

/** What a visitor sees before logging in. Plain links: the demo switch is read when the page loads. */
export default function Landing() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-4xl flex-col items-center gap-8 p-6 text-center">
      <main className="flex flex-1 flex-col items-center justify-center gap-6 pt-6">
        <div className="space-y-2">
          <h1 className="text-3xl font-semibold">Applidar</h1>
          <p className="text-lg">Every application on your radar.</p>
        </div>
        <p className="max-w-md text-muted">Applidar finds the job emails in your Gmail, with read-only access, and shows every application, its status and its deadlines in one place.</p>
        <a href="/?demo" className="rounded-md bg-accent px-6 py-3 font-medium text-white transition duration-150 hover:opacity-90 active:scale-[0.97]">Try the demo</a>
        <a href="/login" className="p-2 text-sm text-muted underline">Log in</a>
        <picture>
          <source srcSet={dark} media="(prefers-color-scheme: dark)" />
          <img src={light} width={1280} height={800} alt="The dashboard with sample data: deadlines first, then counts by status and the list of applications."
            className="h-auto w-full rounded-lg border border-line shadow-lg" />
        </picture>
      </main>
      <footer className="text-sm text-muted">
        Built by <a href="https://www.linkedin.com/in/abhishek-debnath-adx" target="_blank" rel="noreferrer" className="underline">Abhishek Debnath</a>
        {' · '}
        <a href="https://github.com/ADX-hub/applidar" target="_blank" rel="noreferrer" className="underline">View the code on GitHub</a>
      </footer>
    </div>
  )
}
