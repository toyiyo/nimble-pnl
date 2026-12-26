import { lazy, Suspense, useState, useRef, useEffect, useCallback } from 'react';
import { Minus, X, Send, Loader2, XCircle, PanelLeftClose, PanelLeft, GripVertical, ChefHat, Lock, Sparkles } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAiChatContext } from '@/contexts/AiChatContext';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useAiChat } from '@/hooks/useAiChat';
import { useAiChatSessions } from '@/hooks/useAiChatSessions';
import { useAiChatMessages } from '@/hooks/useAiChatMessages';
import { useSubscription } from '@/hooks/useSubscription';
import { AiChatConversationList } from './AiChatConversationList';
import { WritePreviewCard } from './WritePreviewCard';
import { mergeLoadedMessages, selectUnsavedMessages, titleForSession } from '@/lib/aiChatPersistence';
import { cn } from '@/lib/utils';
import { useNavigate } from 'react-router-dom';

// ChatMessage pulls in the markdown + mermaid stack. Load it only when the
// panel shows messages; the effect below prefetches when the panel opens.
const ChatMessage = lazy(() =>
  import('@/components/ChatMessage').then((m) => ({ default: m.ChatMessage }))
);

const MIN_WIDTH = 320;
const MAX_WIDTH = 900;
const DEFAULT_WIDTH = 480;
const STORAGE_KEY = 'ai-chat-panel-width';

/**
 * Main floating AI chat panel.
 * Shows as a Sheet on the right side with conversation list and chat interface.
 */
export function AiChatPanel() {
  const { isOpen, isMinimized, currentSessionId, closeChat, minimizeChat, switchSession, clearCurrentSession } =
    useAiChatContext();
  const { selectedRestaurant } = useRestaurantContext();
  const { hasFeature } = useSubscription();
  const navigate = useNavigate();
  const role = selectedRestaurant?.role;
  const restaurantId = selectedRestaurant?.restaurant_id || '';
  const hasAiAccess = hasFeature('ai_assistant');

  // Prefetch the lazy chunk as soon as the panel opens, before the first
  // message renders.
  useEffect(() => {
    if (isOpen) {
      import('@/components/ChatMessage');
    }
  }, [isOpen]);

  const [input, setInput] = useState('');
  const [showSidebar, setShowSidebar] = useState(false);
  const [panelWidth, setPanelWidth] = useState(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? Math.min(Math.max(parseInt(saved, 10), MIN_WIDTH), MAX_WIDTH) : DEFAULT_WIDTH;
  });
  const [isResizing, setIsResizing] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Session management
  const { createSession, updateTitle } = useAiChatSessions(restaurantId);
  const { messages: dbMessages, saveMessagesBatch } = useAiChatMessages(currentSessionId || undefined);

  // Chat hook
  const {
    messages,
    isStreaming,
    error,
    sendMessage,
    clearMessages,
    abortStream,
    setMessages,
    pendingWrites,
    approveWrite,
    cancelWrite,
  } = useAiChat({ restaurantId });

  // Track the last synced session to prevent overwriting in-flight streaming content
  const lastSyncedSessionRef = useRef<string | null>(null);
  const hasLoadedInitialMessages = useRef(false);
  // The session that owns the running turn. The value is null when no turn runs.
  const turnSessionRef = useRef<string | null>(null);
  // True while a submit waits for createSession. A second submit then does nothing.
  const submittingRef = useRef(false);
  const prevRestaurantIdRef = useRef(restaurantId);

  // A session belongs to one restaurant. When the user selects another
  // restaurant, stop the turn and leave the session of the old restaurant.
  // The first load (no restaurant, then a restaurant) keeps the saved session.
  useEffect(() => {
    const previous = prevRestaurantIdRef.current;
    prevRestaurantIdRef.current = restaurantId;
    if (!previous || previous === restaurantId) return;
    abortStream();
    clearCurrentSession();
    clearMessages();
  }, [restaurantId, abortStream, clearCurrentSession, clearMessages]);

  // IDs of the messages that are in the database. Message IDs are UUIDs, so one
  // set serves all sessions. The panel does not reset the set when the session
  // changes, so it does not save rows of the old session into the new session.
  const savedMessageIdsRef = useRef<Set<string>>(new Set());

  // Load messages from database only when session actually switches
  useEffect(() => {
    if (currentSessionId !== lastSyncedSessionRef.current) {
      hasLoadedInitialMessages.current = false;
      lastSyncedSessionRef.current = currentSessionId;

      // A turn of another session must not add rows to this session. The
      // submit of a new session's first turn sets turnSessionRef, so that
      // turn continues. With no session, the view shows no rows.
      if (!currentSessionId || turnSessionRef.current !== currentSessionId) {
        abortStream();
        clearMessages();
      }
      if (!currentSessionId) return;
    }

    // Load the rows once when they arrive. A streaming turn owns the messages,
    // so the load waits for the end of the turn.
    if (currentSessionId && !hasLoadedInitialMessages.current && !isStreaming && dbMessages.length > 0) {
      dbMessages.forEach((m) => savedMessageIdsRef.current.add(m.id));
      setMessages((prev) => mergeLoadedMessages(dbMessages, prev));
      hasLoadedInitialMessages.current = true;
    }
  }, [currentSessionId, dbMessages, isStreaming, setMessages, clearMessages, abortStream]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Save messages after streaming completes
  useEffect(() => {
    const saveMessages = async () => {
      if (!isStreaming && currentSessionId && messages.length > 0) {
        // Compare the message IDs only. All tool-call rows have content '', so
        // a content comparison drops rows.
        const newMessages = selectUnsavedMessages(messages, savedMessageIdsRef.current);

        if (newMessages.length > 0) {
          try {
            // Mark these messages as being saved
            newMessages.forEach((msg) => savedMessageIdsRef.current.add(msg.id));

            await saveMessagesBatch(
              newMessages.map((msg) => ({
                ...msg,
                session_id: currentSessionId,
              }))
            );

            // Set the title from the first user message of the session.
            const title = titleForSession(messages);
            if (title) {
              updateTitle({ sessionId: currentSessionId, title });
            }
          } catch (err) {
            console.error('Failed to save messages:', err);
            // Remove from saved set if save failed
            newMessages.forEach((msg) => savedMessageIdsRef.current.delete(msg.id));
          }
        }
      }
    };

    saveMessages();
  }, [isStreaming, currentSessionId, messages, saveMessagesBatch, updateTitle]);

  // Resize handlers
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const newWidth = window.innerWidth - e.clientX;
      const clampedWidth = Math.min(Math.max(newWidth, MIN_WIDTH), MAX_WIDTH);
      setPanelWidth(clampedWidth);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      localStorage.setItem(STORAGE_KEY, panelWidth.toString());
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing, panelWidth]);

  const handleNewConversation = useCallback(async () => {
    if (!restaurantId) return;

    // The running turn belongs to the old conversation.
    abortStream();
    try {
      const session = await createSession({ restaurantId });
      switchSession(session.id);
      clearMessages();
    } catch (err) {
      console.error('Failed to create session:', err);
    }
  }, [restaurantId, createSession, switchSession, clearMessages, abortStream]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isStreaming || submittingRef.current) return;
    submittingRef.current = true;

    try {
      let turnSessionId = currentSessionId;
      if (!turnSessionId && restaurantId) {
        try {
          const session = await createSession({ restaurantId });
          turnSessionId = session.id;
        } catch (err) {
          console.error('Failed to create session:', err);
          return;
        }
      }

      const message = input;
      setInput('');
      // Set the owner before the switch, so the load effect keeps this turn.
      turnSessionRef.current = turnSessionId;
      if (turnSessionId && turnSessionId !== currentSessionId) switchSession(turnSessionId);
      try {
        await sendMessage(message);
      } finally {
        if (turnSessionRef.current === turnSessionId) turnSessionRef.current = null;
      }
    } finally {
      submittingRef.current = false;
    }
  };

  const handleQuickAction = (prompt: string) => {
    setInput(prompt);
  };

  // Don't render if closed or minimized
  if (!isOpen || isMinimized) return null;

  const quickActions = [
    { label: 'Show KPIs', prompt: 'Show me the key metrics for this month' },
    { label: 'Inventory Status', prompt: 'What is my current inventory status?' },
    { label: 'Recipe Analytics', prompt: 'Which recipes are most profitable?' },
    { label: 'Sales Summary', prompt: 'Summarize sales for this week' },
  ];

  const renderContent = () => {
    if (hasAiAccess) {
      if (restaurantId) {
        return (
          <div className="flex flex-1 min-h-0">
            {/* Sidebar - Conversation List (hidden by default, toggled) */}
            {showSidebar && (
              <div className="w-52 border-r flex-shrink-0 bg-muted/30">
                <AiChatConversationList
                  restaurantId={restaurantId}
                  onNewConversation={handleNewConversation}
                />
              </div>
            )}

            {/* Main Chat Area */}
            <div className="flex-1 flex flex-col min-w-0">
              {/* Messages */}
              <ScrollArea className="flex-1 px-3">
                {messages.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-center py-8">
                    <div className="p-2 rounded-full bg-gradient-to-br from-primary/20 to-primary/10 mb-3">
                      <ChefHat className="h-6 w-6 text-primary" />
                    </div>
                    <h3 className="text-sm font-medium mb-1">How can I help, Chef?</h3>
                    <p className="text-xs text-muted-foreground max-w-[200px] mb-4">
                      Ask about inventory, sales, recipes, or financials.
                    </p>
                    <div className="flex flex-wrap gap-1.5 justify-center max-w-[280px]">
                      {quickActions.map((action, idx) => (
                        <Badge
                          key={idx}
                          variant="outline"
                          className="cursor-pointer hover:bg-accent transition-colors text-[11px] px-2 py-0.5"
                          onClick={() => handleQuickAction(action.prompt)}
                        >
                          {action.label}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4 py-4">
                    <Suspense
                      fallback={
                        <Skeleton
                          className="h-9 w-[70%] max-w-[85%] rounded-lg"
                          role="status"
                          aria-live="polite"
                          aria-label="Loading messages"
                        />
                      }
                    >
                      {messages.map((message) => (
                        <ChatMessage key={message.id} message={message} />
                      ))}
                    </Suspense>
                    {!isStreaming && pendingWrites.length > 0 && (
                      <div className="space-y-3">
                        {pendingWrites.map((write) => (
                          <WritePreviewCard
                            key={write.key}
                            write={write}
                            onApprove={approveWrite}
                            onCancel={cancelWrite}
                          />
                        ))}
                      </div>
                    )}
                    {isStreaming && (
                      <div className="flex gap-2" role="status" aria-live="polite">
                        <div className="flex-shrink-0">
                          <div className="w-6 h-6 rounded-full bg-gradient-to-br from-primary to-primary/70 flex items-center justify-center">
                            <ChefHat className="h-3.5 w-3.5 text-primary-foreground" aria-hidden="true" />
                          </div>
                        </div>
                        <Card className="max-w-[85%] px-3 py-2 bg-muted/50 border-0 shadow-none">
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            <span>Cooking up a response...</span>
                          </div>
                        </Card>
                      </div>
                    )}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </ScrollArea>

              {/* Error */}
              {error && (
                <div className="px-4 py-2 bg-destructive/10 border-t border-destructive/20" role="alert">
                  <div className="flex items-center gap-2 text-sm text-destructive">
                    <XCircle className="h-4 w-4" aria-hidden="true" />
                    <span className="text-xs">{error}</span>
                  </div>
                </div>
              )}

              {/* Input - Clean minimal design */}
              <div className="p-2 border-t">
                <form onSubmit={handleSubmit} className="flex gap-1.5">
                  <Input
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="Message..."
                    disabled={isStreaming}
                    className="flex-1 text-sm h-9 bg-muted/40 border-0 focus-visible:ring-1"
                    aria-label="Chat message input"
                  />
                  {isStreaming ? (
                    <Button
                      type="button"
                      onClick={abortStream}
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 text-muted-foreground hover:text-destructive"
                      aria-label="Stop generation"
                    >
                      <XCircle className="h-4 w-4" />
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      disabled={!input.trim()}
                      size="icon"
                      className="h-9 w-9"
                      aria-label="Send message"
                    >
                      <Send className="h-4 w-4" />
                    </Button>
                  )}
                </form>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div className="flex-1 flex items-center justify-center p-8 text-center">
          <div>
            <div className="w-16 h-16 mx-auto rounded-full bg-gradient-to-br from-primary/20 to-primary/10 flex items-center justify-center mb-4">
              <ChefHat className="h-8 w-8 text-primary" />
            </div>
            <h3 className="text-lg font-semibold mb-2">No Restaurant Selected</h3>
            <p className="text-muted-foreground text-sm">
              Please select a restaurant to use the Chef Assistant.
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 flex items-center justify-center p-8 text-center">
        <div>
          <div className="w-16 h-16 mx-auto rounded-full bg-gradient-to-br from-amber-500/20 to-amber-500/10 flex items-center justify-center mb-4">
            <Lock className="h-8 w-8 text-amber-600" />
          </div>
          <h3 className="text-lg font-semibold mb-2">Pro Feature</h3>
          <p className="text-muted-foreground text-sm mb-4">
            Chef AI Assistant is available on the Pro plan.
          </p>
          <Button
            onClick={() => {
              closeChat();
              navigate('/settings?tab=subscription');
            }}
            className="gap-2"
          >
            <Sparkles className="h-4 w-4" />
            Upgrade to Pro
          </Button>
        </div>
      </div>
    );
  };

  // Hide for staff and kiosk users
  if (role === 'staff' || role === 'kiosk' || role === 'collaborator_tax_preparer') return null;

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && closeChat()} modal={false}>
      <SheetContent
        side="right"
        hideCloseButton
        className={cn(
          'p-0 border-l shadow-2xl bg-background/98 backdrop-blur-sm',
          'supports-[backdrop-filter]:bg-background/95',
          'flex flex-col'
        )}
        style={{ width: `${panelWidth}px`, maxWidth: '100vw' }}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={() => minimizeChat()}
      >
        {/* Resize handle */}
        <div
          onMouseDown={handleResizeStart}
          className={cn(
            'absolute left-0 top-0 bottom-0 w-1 cursor-col-resize z-50',
            'hover:bg-primary/20 active:bg-primary/30 transition-colors',
            'group flex items-center justify-center',
            isResizing && 'bg-primary/30'
          )}
        >
          <div className="absolute left-0 w-4 h-full" /> {/* Larger hit area */}
          <GripVertical className="h-4 w-4 text-muted-foreground/50 opacity-0 group-hover:opacity-100 transition-opacity -ml-1.5" />
        </div>
        {/* Header - Clean minimal design */}
        <div className="flex items-center justify-between px-3 py-2.5 border-b">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              onClick={() => setShowSidebar(!showSidebar)}
              aria-label={showSidebar ? 'Hide conversations' : 'Show conversations'}
            >
              {showSidebar ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeft className="h-4 w-4" />}
            </Button>
            <div className="p-1.5 rounded-md bg-gradient-to-br from-primary to-primary/70">
              <ChefHat className="h-4 w-4 text-primary-foreground" />
            </div>
            <SheetTitle className="text-sm font-medium">Chef Assistant</SheetTitle>
          </div>
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              onClick={minimizeChat}
              aria-label="Minimize chat"
            >
              <Minus className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              onClick={closeChat}
              aria-label="Close chat"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Subscription gate - Pro tier required */}
        {renderContent()}
      </SheetContent>
    </Sheet>
  );
}
