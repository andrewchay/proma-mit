import type { ReactNode } from 'react'
import './studio-config.css'

export function ConfigPage({ path, title, subtitle, children }: {path:string; title:string; subtitle:ReactNode; children:ReactNode}) {
  return <article className="gv-article gv-record gv-config">
    <div className="gv-over">{path}</div><h1 className="gv-heading">{title}</h1>
    <p className="gv-sub">{subtitle}</p>{children}
  </article>
}

export function ConfigRow({icon,name,detail,children}:{icon?:ReactNode; name:ReactNode; detail:ReactNode; children?:ReactNode}) {
  return <div className="gv-row">{icon}<div className="grow"><b>{name}</b><small>{detail}</small></div>{children}</div>
}
