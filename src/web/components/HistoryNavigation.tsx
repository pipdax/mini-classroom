import { Tabs } from '@base-ui/react/tabs';
import { type ReactNode, useId, useState } from 'react';
import type { HistoryItem, HistorySession } from '../api';
import { historyTargetId } from './HistorySessionView';
import { Icon } from './Icon';

/** 课程目录负责定位原内容，知识点标签保留掌握状态和认知地图入口。 */
export function HistoryNavigation({ sessions, pointCount, children }: {
  sessions: HistorySession[];
  pointCount: number;
  children: ReactNode;
}) {
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const [current, setCurrent] = useState<{ sessionId?: string; itemId?: string }>({ sessionId: sessions[0]?.id });
  const currentSession = sessions.find(session => session.id === current.sessionId) ?? sessions[0];
  const currentItem = currentSession?.items.find(item => item.id === current.itemId);

  function showContent(sessionId: string, itemId?: string) {
    setCurrent({ sessionId, itemId });
    setExpanded(false);
    // 先收起手机目录再定位；不用地址锚点，以免覆盖页面的 hash 路由。
    requestAnimationFrame(() => {
      const target = document.getElementById(historyTargetId(sessionId, itemId));
      if (!target) return;
      target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
    });
  }

  return (
    <section className="panel history-navigation" aria-label="课程导航与知识点" data-expanded={expanded}>
      <button type="button" className="history-navigation-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>
        课程目录<Icon name="chevron" />
      </button>
      <div id={bodyId} className="history-navigation-body">
        <Tabs.Root defaultValue="courses">
          <Tabs.List className="history-navigation-tabs" aria-label="回看目录" activateOnFocus>
            <Tabs.Tab value="courses">课程导航</Tabs.Tab>
            <Tabs.Tab value="points">知识点<span className="chip">{pointCount}</span></Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="courses" keepMounted>
            <nav className="history-course-navigation" aria-label="当天课程">
              {sessions.map((session, index) => {
                const points = new Map<string, HistoryItem>();
                for (const item of session.items) {
                  // 一节中同一知识点只列一次，定位到它第一次出现的位置。
                  if (!points.has(item.point.id)) points.set(item.point.id, item);
                }
                const selected = currentSession?.id === session.id;
                return (
                  <div key={session.id} className="history-course-group" data-current={selected}>
                    <button type="button" className="history-course-link" aria-controls={historyTargetId(session.id)}
                      aria-current={selected && !currentItem ? 'location' : undefined} onClick={() => showContent(session.id)}>
                      课程{index + 1}
                    </button>
                    {points.size > 0 && <div className="history-course-points">
                      {[...points.values()].map(item => (
                        <button key={item.point.id} type="button" className="history-point-capsule" aria-controls={historyTargetId(session.id, item.id)}
                          aria-current={selected && currentItem?.id === item.id ? 'location' : undefined} onClick={() => showContent(session.id, item.id)}>
                          {item.point.title}
                        </button>
                      ))}
                    </div>}
                  </div>
                );
              })}
            </nav>
          </Tabs.Panel>
          <Tabs.Panel value="points" keepMounted>{children}</Tabs.Panel>
        </Tabs.Root>
      </div>
    </section>
  );
}
