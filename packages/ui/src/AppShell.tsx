/**
 * Everything an app needs to belong to abdash labs, in one wrapper.
 *
 * Names the app on <html> so the theme picks its accent, puts the banner above
 * the content and the byline in the corner. An app opts in with one element and
 * keeps full control of everything inside it: this deliberately imposes no
 * layout, because six apps that share a container start looking like six tabs
 * of the same app.
 *
 * Each index.html already carries data-app, so the first paint has the right
 * accent. Setting it again here costs nothing and covers an entry point that
 * forgot.
 */
import { useEffect, type ReactNode } from 'react'
import { Byline } from './Byline'
import { DevBanner } from './DevBanner'

export type AppName = 'recto' | 'asksheet' | 'critiq' | 'raglab' | 'graphread' | 'planemode'

export interface AppShellProps {
  app: AppName
  children: ReactNode
}

export function AppShell({ app, children }: AppShellProps) {
  useEffect(() => {
    document.documentElement.dataset.app = app
  }, [app])

  return (
    <>
      <DevBanner />
      <div className="labs-app labs-fade">{children}</div>
      <Byline app={app} />
    </>
  )
}
