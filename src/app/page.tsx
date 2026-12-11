'use client';

import { useState, useCallback, useEffect } from 'react';
import toast from 'react-hot-toast';
import Sidebar, { TabType } from '@/components/Sidebar';
import ChatView from '@/components/ChatView';
import ContextMemoryHub from '@/components/ContextMemoryHub';
import MCPServersPanel from '@/components/MCPServersPanel';
import WorkflowsView from '@/components/WorkflowsView';
import ModelHub from '@/components/ModelHub';
import SplashScreen from '@/components/SplashScreen';
import WelcomeScreen from '@/components/WelcomeScreen';
import AnalyticsView from '@/components/AnalyticsView';
import MarketplaceView from '@/components/MarketplaceView';
import DependenciesPanel from '@/components/DependenciesPanel';
import { useSocket } from '@/hooks/useSocket';
import { useAppSelector } from '@/hooks/useStore';
import { selectSessionId } from '@/store/sessionSlice';

export default function Home() {
  const [activeTab, setActiveTab] = useState<TabType>('chat');
  const [isBackendReady, setIsBackendReady] = useState(false);
  // Fires much earlier than isBackendReady — as soon as the backend answers
  // at all, well before Qdrant/embedding preload/model checks finish. SQLite
  // (and so the account row) is already up by then, so this is what gates
  // the account check now, instead of waiting for full readiness.
  const [backendReachable, setBackendReachable] = useState(false);

  // The "Your Mac is ready" hardware screen — shown exactly once, ever, the
  // first time this install reaches the main app (not once per launch).
  // Defaults to true (already seen) so a flaky status fetch fails toward
  // never re-showing it, rather than risking an annoying repeat.
  const [welcomeSeen, setWelcomeSeen] = useState(true);
  const [welcomeChecked, setWelcomeChecked] = useState(false);
  // Gated on backendReachable, not the full isBackendReady — same reasoning
  // as the account check above (SQLite, which /api/onboarding/status reads,
  // is already up as soon as the backend answers at all) — and this is what
  // lets WelcomeScreen render before SplashScreen's boot/model-download
  // sequence rather than after it (see the render order below): the
  // hardware read it shows (/api/hardware/detect) has no SQLite/Qdrant/model
  // dependency either, so there's no real reason a first-time user should
  // ever have sat through model download before seeing it in the first place.
  useEffect(() => {
    if (!backendReachable) return;
    fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'}/api/onboarding/status`, { cache: 'no-store' })
      .then(res => res.json())
      .then(data => setWelcomeSeen(!!data.welcome_seen))
      .catch(() => {})
      .finally(() => setWelcomeChecked(true));
  }, [backendReachable]);

  const {
    messages,
    status,
    isStreaming,
    streamingContent,
    statusText,
    sendMessage,
    cancelGeneration,
    clearMessages,
    switchSession,
  } = useSocket();

  const currentSessionId = useAppSelector(selectSessionId);
  const [sessions, setSessions] = useState<any[]>([]);

  const fetchSessions = useCallback(async () => {
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'}/api/chat/sessions`);
      const data = await res.json();
      setSessions(Array.isArray(data) ? data : []);
    } catch {
      toast.error('Could not load chat sessions.');
    }
  }, []);

  // Refresh sessions list on mount and whenever a message is sent
  useEffect(() => { fetchSessions(); }, [fetchSessions]);
  useEffect(() => {
    if (messages.length > 0) fetchSessions();
  }, [messages.length, fetchSessions]);

  const handleNewChat = useCallback(() => {
    switchSession();
    setActiveTab('chat');
  }, [switchSession]);

  const handleSelectSession = useCallback((sessionId: string) => {
    switchSession(sessionId);
    setActiveTab('chat');
  }, [switchSession]);

  // Confirmation is Sidebar's own "click again to delete" arm (see its
  // armedDeleteId) — not a native confirm(), which blocks the whole
  // Electron renderer until dismissed (confirmed the hard way building the
  // workflow-delete feature; see Sidebar.tsx's eraseArmed comment).
  const handleDeleteSession = useCallback(async (sessionId: string, e: React.MouseEvent) => {
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'}/api/chat/sessions/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        setSessions(prev => prev.filter(s => s.id !== sessionId));
        // If we deleted the currently open session, start a new chat
        if (currentSessionId === sessionId) {
          switchSession();
          setActiveTab('chat');
        }
      } else {
        toast.error('Failed to delete chat.');
      }
    } catch (err) {
      toast.error('Network error while deleting chat.');
    }
  }, [currentSessionId, switchSession]);

  // A blank title clears the custom title back to the auto-derived preview
  // (see backend's set_conversation_title) — optimistic update here so the
  // sidebar reflects the new name instantly instead of waiting on a refetch,
  // reverted via fetchSessions() if the request actually failed.
  const handleRenameSession = useCallback(async (sessionId: string, title: string) => {
    setSessions(prev => prev.map(s => s.id === sessionId ? { ...s, preview: title || s.preview, is_custom_title: !!title } : s));
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'}/api/chat/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title }),
        }
      );
      if (!res.ok) {
        toast.error('Failed to rename chat.');
        fetchSessions();
      } else {
        fetchSessions();
      }
    } catch (err) {
      toast.error('Network error while renaming chat.');
      fetchSessions();
    }
  }, [fetchSessions]);

  const recentChats = sessions.map(s => ({
    id: s.id,
    preview: s.preview || 'Untitled chat',
  }));

  // Hardware-detection welcome screen, shown before the boot/model-download
  // sequence (SplashScreen below) rather than after — it only needs the
  // backend reachable (see the effect above), so a first-time user should
  // see "here's what we found on your machine" first, and only then move
  // on to picking/downloading a model. Still shown at most once ever.
  if (backendReachable && welcomeChecked && !welcomeSeen) {
    return <WelcomeScreen onContinue={() => setWelcomeSeen(true)} />;
  }

  if (!isBackendReady) {
    return (
      <SplashScreen
        onReady={() => setIsBackendReady(true)}
        onGoToLLMPanel={() => { setIsBackendReady(true); setActiveTab('llms'); }}
        onBackendReachable={() => setBackendReachable(true)}
      />
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-aegis-base text-aegis-text-primary font-sans antialiased">
      {/* Sidebar */}
      <Sidebar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onNewChat={handleNewChat}
        recentChats={recentChats}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
        onRenameSession={handleRenameSession}
        activeSessionId={currentSessionId ?? undefined}
      />

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Kept mounted and just hidden (rather than conditionally
            rendered like every other tab below) when navigating away —
            ChatView carries a lot of its own local state (the composer's
            in-progress text, scroll position, pending attachments, the
            doc-status polling effect) that a full unmount/remount would
            silently wipe every time, plus the cost of re-rendering the
            entire message history and re-running every mount effect from
            scratch. That combination is what was showing up as "laggy,
            and I can't type" when coming back to chat after visiting
            another tab — display:none preserves all of it instead of
            tearing the component down and rebuilding it. */}
        <div className={activeTab === 'chat' ? 'contents' : 'hidden'}>
          <ChatView
            messages={messages}
            status={status}
            isStreaming={isStreaming}
            streamingContent={streamingContent}
            statusText={statusText}
            onSendMessage={sendMessage}
            onCancelGeneration={cancelGeneration}
            onClearMessages={clearMessages}
            onOpenContextPanel={() => setActiveTab('context')}
            onOpenMarketplace={() => setActiveTab('marketplace')}
          />
        </div>
        {activeTab === 'mcp_servers' && (
          <MCPServersPanel />
        )}
        {activeTab === 'workflows' && (
          <WorkflowsView />
        )}
        {(activeTab === 'llms' || activeTab === 'model_hub') && (
          <ModelHub />
        )}
        {activeTab === 'context' && (
          <ContextMemoryHub />
        )}
        {activeTab === 'analytics' && (
          <AnalyticsView />
        )}
        {activeTab === 'marketplace' && (
          <MarketplaceView />
        )}
        {activeTab === 'dependencies' && (
          <DependenciesPanel />
        )}
      </div>
    </div>
  );
}
