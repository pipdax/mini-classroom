import { useCallback, useEffect, useRef, useState } from 'react';
import { createAnswerDrafts } from './answer-drafts';
import { createWindowDrafts, WindowDrafts } from './window-drafts';
import { type Session, type Topic, api } from './api';
import { Icon, type IconName, Mark } from './components/Icon';
import { OnboardingTour } from './components/OnboardingTour';
import { TopicNavItem } from './components/TopicNavItem';
import { useResource } from './hooks';
import { TOUR_STEPS } from './onboarding';
import { useReminders } from './reminders';
import { type Theme, applyTheme, readTheme, saveTheme } from './theme';
import { type Route, navigate, routeHash, useRoute } from './router';
import { DayReviewPage } from './screens/DayReviewPage';
import { HomeScreen } from './screens/HomeScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { LearnScreen } from './screens/LearnScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { MapScreen } from './screens/MapScreen';
import { PersonalizationScreen } from './screens/PersonalizationScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { StarMapScreen } from './screens/StarMapScreen';
import { TodayScreen } from './screens/TodayScreen';
import { TopicScreen } from './screens/TopicScreen';
import { TopicPlanningScreen } from './screens/TopicPlanningScreen';
import './styles.css';

const NAV: { route: Route; label: string; icon: IconName }[] = [
  { route: { name: 'home' }, label: '首页', icon: 'home' },
  { route: { name: 'today' }, label: '今天', icon: 'today' },
  { route: { name: 'history' }, label: '历史课程', icon: 'history' },
  { route: { name: 'map' }, label: '认知地图', icon: 'map' },
  { route: { name: 'starmap' }, label: '认知星图', icon: 'stars' },
  { route: { name: 'library' }, label: '速查表与导出', icon: 'library' },
];

const PREFERENCES_NAV: { route: Route; label: string; icon: IconName }[] = [
  { route: { name: 'personalization', tab: 'learning' }, label: '个性化', icon: 'personalize' },
  { route: { name: 'settings' }, label: '设置', icon: 'settings' },
];

const TITLES: Record<Route['name'], string> = {
  home: '首页',
  today: '今天',
  history: '历史课程',
  learn: '微课堂',
  map: '认知地图',
  starmap: '认知星图',
  topic: '学习主题',
  'topic-draft': '明确学习目标',
  library: '速查表与导出',
  settings: '设置',
  personalization: '个性化',
  review: '历史课程',
};

export function App() {
  const route = useRoute();
  const [theme, setTheme] = useState(readTheme);
  const [menuOpen, setMenuOpen] = useState(false);
  const onboarding = useResource(api.onboarding, []);
  const [tourIndex, setTourIndex] = useState<number | null>(null);
  const [tourClosing, setTourClosing] = useState(false);
  const [tourSaveError, setTourSaveError] = useState('');
  const tourDismissed = useRef(false);
  const expectedTourRoute = useRef<string | null>(null);
  const tourStep = tourIndex !== null ? TOUR_STEPS[tourIndex] : undefined;
  const tourPageReady = Boolean(tourStep && routeHash(route) === routeHash(tourClosing ? { name: 'home' } : tourStep.route));
  // 开始的一节放在内存里；刷新学习页时由服务端恢复未完成的一节
  const [session, setSession] = useState<{ session: Session; notice?: string } | null>(null);
  const [answerDrafts] = useState(createAnswerDrafts);
  const [windowDrafts] = useState(createWindowDrafts);
  const topics = useResource(() => api.listTopics().then((r) => r.topics), [route.name]);
  const [topicRevision, setTopicRevision] = useState(0);
  useReminders();

  function toggleTheme() {
    const next = theme === 'warm' ? 'light' : 'warm';
    applyTheme(next);
    saveTheme(next);
    setTheme(next);
  }

  function onTopicDeleted() {
    setSession(null);
    setTopicRevision(revision => revision + 1);
    navigate({ name: 'home' });
    void topics.reload();
  }

  function onBackupRestored() {
    setSession(null);
    answerDrafts.clear();
    windowDrafts.clear();
    setTopicRevision(revision => revision + 1);
    void topics.reload();
    void onboarding.reload();
  }

  useEffect(() => setMenuOpen(false), [route]);

  const showTourStep = useCallback((index: number) => {
    const nextRoute = routeHash(TOUR_STEPS[index]!.route);
    expectedTourRoute.current = nextRoute;
    setMenuOpen(false);
    setTourIndex(index);
    // 教程只替换当前页面，不把每一步都加入浏览器返回历史。
    if (window.location.hash !== nextRoute) window.location.replace(nextRoute);
  }, []);

  useEffect(() => {
    if (!expectedTourRoute.current || routeHash(route) === expectedTourRoute.current) return;
    // 浏览器返回或外部跳转应正常离开教程，不能强行拉回某个步骤。
    expectedTourRoute.current = null;
    tourDismissed.current = true;
    setTourIndex(null);
    setTourClosing(false);
  }, [route]);

  useEffect(() => {
    if (route.name === 'home' && tourIndex === null && onboarding.data?.seen === false && !tourDismissed.current) showTourStep(0);
  }, [route.name, tourIndex, onboarding.data, showTourStep]);

  const saveTourStatus = useCallback(async () => {
    setTourSaveError('');
    try {
      await api.dismissOnboarding();
    } catch {
      setTourSaveError('教程已关闭，但未能保存，下次打开时可能再次出现。');
    }
  }, []);

  const dismissTour = useCallback(() => {
    tourDismissed.current = true;
    expectedTourRoute.current = null;
    setTourIndex(null);
    setTourClosing(false);
    setMenuOpen(false);
    void saveTourStatus();
  }, [saveTourStatus]);

  function closeTour() {
    const home = routeHash({ name: 'home' });
    expectedTourRoute.current = home;
    setMenuOpen(false);
    setTourClosing(true);
    if (window.location.hash !== home) window.location.replace(home);
  }

  const startSession = (next: Session, notice?: string) => {
    setSession({ session: next, notice });
    navigate({ name: 'learn' });
  };

  // 教程放在页面之外，切换全屏星图时也保持同一个遮罩和当前步骤。
  const page = route.name === 'starmap'
    ? <StarMapScreen pointId={route.pointId} knownId={route.knownId} domainId={route.domainId} menu={<NavDropdown route={route} topics={topics.data ?? []} onTopicDeleted={onTopicDeleted} theme={theme} onToggleTheme={toggleTheme} />} />
    : (
    <div className="app">
      <nav className={`sidebar ${!tourClosing && menuOpen ? 'open' : ''} ${tourStep ? 'tour-navigation' : ''}`} aria-label="主导航">
        <div className="brand">
          <a className="brand-home" href={routeHash({ name: 'home' })} aria-label="微课堂首页" onClick={() => setMenuOpen(false)}>
            <Mark />
            <span>微课堂</span>
          </a>
          <button type="button" className="icon-btn close-menu" style={{ marginLeft: 'auto' }} aria-label="关闭菜单" onClick={() => setMenuOpen(false)}>
            <Icon name="close" />
          </button>
        </div>
        <div className="sidebar-scroll">
          {NAV.map((item) => (
            <a key={item.label} className="nav-item" href={routeHash(item.route)} aria-current={isCurrent(route, item.route) ? 'page' : undefined} onClick={() => setMenuOpen(false)}>
              <Icon name={item.icon} />
              {item.label}
            </a>
          ))}
          <TopicNav topics={topics.data ?? []} route={route} onDeleted={onTopicDeleted} />
        </div>
        <div className="sidebar-bottom">
          <div className="sidebar-preferences" role="group" aria-label="设置与个性化">
            <PreferencesNav route={route} theme={theme} onToggleTheme={toggleTheme} onNavigate={() => setMenuOpen(false)} />
          </div>
        </div>
      </nav>
      <div className="sheet">
        <header className="topbar">
          <button type="button" className="icon-btn" aria-label="打开菜单" onClick={() => setMenuOpen(true)}>
            <Icon name="menu" />
          </button>
          <span className="t-title">{TITLES[route.name]}</span>
          <Mark />
          <span style={{ width: 8 }} />
        </header>
        <main className="canvas">
          {route.name === 'home' && tourSaveError && <p className="error-text" role="alert">{tourSaveError} <button type="button" className="card-link" onClick={() => void saveTourStatus()}>重试保存</button></p>}
          {route.name === 'home' && <HomeScreen key={topicRevision} topics={topics.data} topicsError={topics.error} onTopicsChanged={topics.reload} onStart={startSession} onOpenTutorial={() => showTourStep(0)} />}
          {route.name === 'today' && <TodayScreen topics={topics.data} onTopicsChanged={topics.reload} onStart={startSession} />}
          {route.name === 'history' && <HistoryScreen key={route.topicId ?? 'all'} topicId={route.topicId} month={route.month} topics={topics.data} topicsError={topics.error} onTopicsChanged={topics.reload} />}
          {route.name === 'review' && <DayReviewPage key={`${route.day}:${route.topicId ?? ''}`} day={route.day} topicId={route.topicId} />}
          {route.name === 'learn' && <LearnScreen initial={session} answerDrafts={answerDrafts} onDone={() => setSession(null)} />}
          {route.name === 'map' && <MapScreen pointId={route.pointId} />}
          {route.name === 'topic' && <TopicScreen key={route.topicId} topicId={route.topicId} onTopicsChanged={topics.reload} />}
          {route.name === 'topic-draft' && <TopicPlanningScreen key={route.draftId} draftId={route.draftId} onTopicsChanged={topics.reload} />}
          {route.name === 'library' && <LibraryScreen cheatsheetId={route.cheatsheetId} onTopicsChanged={topics.reload} onRestored={onBackupRestored} />}
          {route.name === 'settings' && <SettingsScreen />}
          {route.name === 'personalization' && <PersonalizationScreen tab={route.tab} />}
        </main>
      </div>
    </div>
  );

  return (
    <>
      <WindowDrafts.Provider value={windowDrafts}>{page}</WindowDrafts.Provider>
      {tourStep && tourIndex !== null && <OnboardingTour index={tourIndex} ready={tourPageReady} closing={tourClosing} onChange={showTourStep} onClose={closeTour} onDismiss={dismissTour} />}
    </>
  );
}

function isCurrent(route: Route, target: Route): boolean {
  if (target.name === 'today') return route.name === 'today' || route.name === 'learn';
  if (target.name === 'history') return route.name === 'history' || route.name === 'review';
  return route.name === target.name;
}

/** 侧栏和全屏菜单共用设置入口；夜间模式只占设置右侧的一小格。 */
function PreferencesNav({ route, theme, onToggleTheme, onNavigate }: {
  route: Route;
  theme: Theme;
  onToggleTheme: () => void;
  onNavigate: () => void;
}) {
  return PREFERENCES_NAV.map(item => (
    <div key={item.label} className="preference-row">
      <a className="nav-item" href={routeHash(item.route)} aria-current={isCurrent(route, item.route) ? 'page' : undefined} onClick={onNavigate}>
        <Icon name={item.icon} />{item.label}
      </a>
      {item.route.name === 'settings' && (
        <span className="theme-toggle-slot">
          <button type="button" className="icon-btn theme-toggle" aria-label="夜间模式" aria-pressed={theme === 'warm'}
            title={theme === 'warm' ? '切换到日间模式' : '切换到夜间模式（暖纸灰）'} onClick={onToggleTheme}>
            <Icon name="moon" />
          </button>
        </span>
      )}
    </div>
  ));
}

/** 全屏页面用的下拉菜单：内容与侧栏相同，点外面或按 Esc 收起 */
function NavDropdown({ route, topics, onTopicDeleted, theme, onToggleTheme }: {
  route: Route;
  topics: Topic[];
  onTopicDeleted: () => void;
  theme: Theme;
  onToggleTheme: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [topicActionsOpen, setTopicActionsOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open || topicActionsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, topicActionsOpen]);

  return (
    <div className="nav-dropdown" ref={boxRef}>
      <button type="button" className="icon-btn" aria-label="菜单" title="菜单" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="menu" />
      </button>
      {open && (
        <nav className="nav-dropdown-panel" aria-label="主导航">
          {NAV.map((item) => (
            <a key={item.label} className="nav-item" href={routeHash(item.route)} aria-current={isCurrent(route, item.route) ? 'page' : undefined} onClick={() => setOpen(false)}>
              <Icon name={item.icon} />
              {item.label}
            </a>
          ))}
          <TopicNav topics={topics} route={route} onDeleted={onTopicDeleted} onActionsOpenChange={setTopicActionsOpen} />
          <div className="nav-dropdown-divider" />
          <PreferencesNav route={route} theme={theme} onToggleTheme={onToggleTheme} onNavigate={() => setOpen(false)} />
        </nav>
      )}
    </div>
  );
}

/** 侧栏里的学习主题：每个主题是一个页面 */
function TopicNav({ topics, route, onDeleted, onActionsOpenChange }: {
  topics: Topic[];
  route: Route;
  onDeleted: () => void;
  onActionsOpenChange?: (open: boolean) => void;
}) {
  if (topics.length === 0) return null;
  return (
    <>
      <div className="group-label">学习主题</div>
      {topics.map((t) => (
        <TopicNavItem key={t.id} topic={t} current={route.name === 'topic' && route.topicId === t.id}
          onDeleted={onDeleted} onActionsOpenChange={onActionsOpenChange} />
      ))}
    </>
  );
}
