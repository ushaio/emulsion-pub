import { useState } from 'react'
import ReactDOM from 'react-dom/client'
import './src/index.css'
import { CollapsibleListPane } from '@/pages/admin-logs/shared/CollapsibleListPane'
import { CollapsibleSidePane } from '@/pages/admin-logs/shared/CollapsibleSidePane'

const t = (key: string) => key

function ListContent() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '0 8px' }}>
      <div style={{ height: 28, background: 'var(--muted, #f4f4f5)', borderRadius: 4 }} />
      {Array.from({ length: 14 }).map((_, index) => (
        <div key={index} style={{ height: 34, background: 'var(--card, #fff)', border: '1px solid var(--border, #e5e7eb)', borderRadius: 4 }}>
          row {index + 1}
        </div>
      ))}
    </div>
  )
}

function Scenario({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section style={{ margin: 16 }}>
      <div style={{ font: '12px/1.6 monospace', marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'flex', height: 420, border: '1px solid #888', overflow: 'hidden' }}>{children}</div>
    </section>
  )
}

function Harness() {
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [editorCollapsed, setEditorCollapsed] = useState(false)
  const [sideOpen, setSideOpen] = useState(true)

  return (
    <div style={{ paddingBottom: 40 }}>
      <Scenario label="A: list pane + rail (list view)">
        <CollapsibleListPane collapsed={railCollapsed} onToggle={() => setRailCollapsed((v) => !v)} t={t} showCollapsedRail>
          <ListContent />
        </CollapsibleListPane>
        <div style={{ flex: 1, padding: 12 }}>main (rail scenario)</div>
      </Scenario>

      <Scenario label="B: list pane without rail (editor view)">
        <CollapsibleListPane collapsed={editorCollapsed} onToggle={() => setEditorCollapsed((v) => !v)} t={t} showCollapsedRail={false}>
          <ListContent />
        </CollapsibleListPane>
        <div style={{ flex: 1, padding: 12 }}>main (editor scenario)</div>
      </Scenario>

      <Scenario label="C: side pane (photo library)">
        <div style={{ flex: 1, padding: 12 }}>editor column</div>
        <CollapsibleSidePane open={sideOpen} className="-ml-px" innerClassName="w-[340px] xl:w-[390px]">
          <div style={{ height: '100%', border: '1px solid var(--border, #e5e7eb)', background: 'var(--card, #fff)', padding: 8 }}>
            <div style={{ height: 28, background: 'var(--muted, #f4f4f5)', borderRadius: 4, marginBottom: 8 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {Array.from({ length: 9 }).map((_, index) => (
                <div key={index} style={{ aspectRatio: '4/5', background: 'var(--muted, #f4f4f5)' }} />
              ))}
            </div>
          </div>
        </CollapsibleSidePane>
      </Scenario>

      <div style={{ display: 'flex', gap: 8, padding: '0 16px' }}>
        <button type="button" data-harness="toggle-rail" onClick={() => setRailCollapsed((v) => !v)}>
          toggle rail pane
        </button>
        <button type="button" data-harness="toggle-editor" onClick={() => setEditorCollapsed((v) => !v)}>
          toggle editor pane
        </button>
        <button type="button" data-harness="toggle-side" onClick={() => setSideOpen((v) => !v)}>
          toggle side pane
        </button>
        <span data-harness="rail-state">{String(railCollapsed)}</span>
        <span data-harness="editor-state">{String(editorCollapsed)}</span>
        <span data-harness="side-state">{String(sideOpen)}</span>
      </div>
    </div>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Harness />)
