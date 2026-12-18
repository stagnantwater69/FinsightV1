import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import type { BusinessProfile, ChatMessage, ChatMessageVersion, ChatRegenerateResponse, ChatSendResponse, ConversationDetail, InteractionModule } from '../../src/lib/types';
import type { ChatStore } from '../../src/lib/chatStore';
import * as fixtures from './support/fixtures';
import { chatConversation, chatMetadata, chatResponse, deferred } from './support/chatFixtures';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPut = vi.fn();
const apiPatch = vi.fn();
const apiDelete = vi.fn();
const navigate = vi.fn();
const onClose = vi.fn();
let selected: BusinessProfile | null = fixtures.businessProfile;

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    put: (...args: unknown[]) => apiPut(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
  errorMessage: (error: unknown) => error instanceof Error ? error.message : 'Request failed.',
}));
vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({ selected, profiles: selected ? [selected] : [], categories: fixtures.categories }),
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate }) }));
let reduceMotion = true;
vi.mock('../../src/lib/useReducedMotion', () => ({ useReducedMotion: () => reduceMotion }));

const { AskFinSight } = await import('../../src/components/AskFinSight');

const answerVersion = (id: number, content: string, feedback: 'up' | 'down' | null = null): ChatMessageVersion => ({
  id, content, createdAt: '2026-10-12T04:00:00.000Z', metadata: { ...chatMetadata, followUps: [`More about ${content}`] }, feedback,
});

/** What the server returns for "Try another answer" on the fixture answer 102. */
function regenerated(): ChatRegenerateResponse {
  const versions = [answerVersion(102, chatResponse().assistantMessage.content), answerVersion(103, 'Stock leads your costs this month.')];
  return {
    kind: 'regenerate', conversation: chatConversation, replyToId: 101, provider: 'gemini', detectedAmount: null,
    assistantMessage: { ...versions[1]!, role: 'assistant', replyToId: 101, versionIndex: 2, versionCount: 2, versions },
  };
}

/** A saved conversation whose one question has three answers, the third active. */
function threeAnswers(): ConversationDetail {
  const versions = [answerVersion(41, 'Answer one', 'up'), answerVersion(45, 'Answer two'), answerVersion(46, 'Answer three')];
  const question: ChatMessage = { id: 40, role: 'user', content: 'How did sales go?', createdAt: '2026-10-12T03:59:00.000Z', replyToId: null, versionIndex: 1, versionCount: 1 };
  return {
    ...chatConversation, nextCursor: null,
    messages: [question, { ...versions[2]!, role: 'assistant', replyToId: 40, versionIndex: 3, versionCount: 3, versions }],
  };
}

/** Long-presses a question bubble, with the window position the real menu is anchored from. */
async function openMessageMenu(bubble: { unstable_fiber?: unknown }) {
  type Fiber = { return?: Fiber; stateNode?: { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } };
  let fiber = (bubble as unknown as { unstable_fiber: Fiber }).unstable_fiber;
  while (fiber && typeof fiber.stateNode?.measureInWindow !== 'function') fiber = fiber.return!;
  vi.mocked(fiber.stateNode!.measureInWindow!).mockImplementation((callback) => callback(120, 200, 240, 44));
  await fireEvent(bubble as never, 'longPress');
}
const { AiChatProvider, useAiChat } = await import('../../src/context/AiChatContext');
const { ThemeProvider, useThemeControl } = await import('../../src/context/ThemeContext');
let setTheme: (mode: 'light' | 'dark') => void;
let exposedChat: ChatStore;

function ThemeProbe() {
  setTheme = useThemeControl().setMode;
  return null;
}

function ChatProbe() {
  exposedChat = useAiChat();
  return null;
}

function tree(module: InteractionModule = 'Expense Insights', visible = true) {
  return <ThemeProvider initialMode="light">
    <ThemeProbe />
    <AiChatProvider><ChatProbe /><AskFinSight visible={visible} onClose={onClose} module={module} /></AiChatProvider>
  </ThemeProvider>;
}

async function ask(queries: Awaited<ReturnType<typeof render>>, question = 'Which category is highest?') {
  await fireEvent.changeText(queries.getByLabelText('Ask about your business'), question);
  await fireEvent.press(queries.getByRole('button', { name: 'Send' }));
}

function mockMissingSendStatus() {
  apiGet.mockImplementation((path: string) => path.startsWith('/ai/send-requests/')
    ? Promise.reject(Object.assign(new Error('Send request not found'), { status: 404 }))
    : Promise.resolve([]));
}

beforeEach(() => {
  selected = fixtures.businessProfile;
  reduceMotion = true;
  for (const spy of [apiGet, apiPost, apiPut, apiPatch, apiDelete, navigate, onClose]) spy.mockReset();
  apiGet.mockResolvedValue([]);
  apiPost.mockImplementation((_path: string, body: { question: string }) => {
    const response = chatResponse(body.question);
    const offset = (apiPost.mock.calls.length - 1) * 2;
    return Promise.resolve({
      ...response,
      userMessage: { ...response.userMessage, id: 101 + offset },
      assistantMessage: { ...response.assistantMessage, id: 102 + offset },
    });
  });
  apiPut.mockResolvedValue(undefined);
});
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

describe('Ask FinSight native chat interactions', () => {
  it('clears the untouched record prompt when dismissed before sending', async () => {
    const { AskAboutRecord } = await import('../../src/components/AskAboutRecord');
    const record = { businessProfileId: fixtures.businessProfile.id, id: 53, type: 'sales' as const };
    const q = await render(<ThemeProvider initialMode="light"><AiChatProvider><ChatProbe />
      <AskAboutRecord record={record} disabled={false} />
    </AiChatProvider></ThemeProvider>);
    await fireEvent.press(q.getByText('Ask about this sale'));
    expect(exposedChat.getState().pendingFocus).toEqual({ kind: 'record', recordType: 'sales', recordId: 53 });
    await fireEvent.press(q.getAllByLabelText('Close Ask FinSight')[0]!);
    await waitFor(() => expect(exposedChat.getState().pendingFocus).toBeNull());
    expect(exposedChat.getState().input).toBe('');
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('keeps the owner in control of a record question and sends only the selected record reference', async () => {
    const { AskAboutRecord } = await import('../../src/components/AskAboutRecord');
    const record = { businessProfileId: fixtures.businessProfile.id, id: 72, type: 'expense' as const };
    const page = () => <ThemeProvider initialMode="light"><AiChatProvider>
      <AskAboutRecord record={record} disabled={false} />
    </AiChatProvider></ThemeProvider>;
    const q = await render(page());
    await fireEvent.press(q.getByText('Ask about this expense'));
    expect(q.getByLabelText('Ask about your business').props.value).toContain('this expense');
    expect(apiPost).not.toHaveBeenCalled();
    await fireEvent.press(await q.findByRole('button', { name: 'Ask: What did the duplicate check find?' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/ai/conversations', expect.objectContaining({
      originModule: 'Records Review', businessProfileId: record.businessProfileId,
      focus: { kind: 'record', recordType: 'expense', recordId: 72 },
    })));
    selected = { ...fixtures.businessProfile, id: record.businessProfileId + 1 };
    await q.rerender(page());
    expect(q.queryByText('Ask about this expense')).toBeNull();
    expect(q.queryByLabelText('Ask about your business')).toBeNull();
  });

  it('offers an expense breakdown instead of prompting the owner to cut spending', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(path === '/ai/starters'
      ? { starters: [{ id: 'static', text: 'How can I reduce my expenses?' }] } : []));
    const q = await render(tree());
    expect(await q.findByRole('button', { name: 'Ask: Which of my expenses look unusual?' })).toBeTruthy();
    expect(q.queryByText(/reduce my expenses/i)).toBeNull();
  });

  it('opens Recovery Target as its own module and accepts a local answer', async () => {
    apiPost.mockImplementationOnce((_path: string, body: { question: string }) => Promise.resolve({
      ...chatResponse(body.question), provider: 'local',
    }));
    const queries = await render(tree('Recovery Target'));
    const starter = await queries.findByRole('button', { name: 'Ask: How did you calculate my recovery target?' });
    expect(apiGet.mock.calls.filter(([path]) => path === '/ai/starters').map(([, query]) => query.module)).toEqual(['Recovery Target']);
    await fireEvent.press(starter);
    expect(await queries.findByText(/Stock is your largest recorded expense/)).toBeTruthy();
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/ai/conversations', expect.objectContaining({
      businessProfileId: fixtures.businessProfile.id, originModule: 'Recovery Target', pageModule: 'Recovery Target',
    }));
    expect(queries.queryByText(/unreachable right now/)).toBeNull();
  });

  it('keeps the original thread and sends the current screen with each turn', async () => {
    const queries = await render(tree('Expense Insights'));
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    expect(apiPost.mock.calls[0]?.[1].pageModule).toBe('Expense Insights');
    await queries.rerender(tree('Expense Insights', false));
    await queries.rerender(tree('Recovery Target'));
    await ask(queries, 'How did you get 27375.23?');
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/ai/conversations/17/messages', expect.objectContaining({
      businessProfileId: fixtures.businessProfile.id, pageModule: 'Recovery Target', question: 'How did you get 27375.23?',
    })));
    expect(apiPost.mock.calls[1]?.[1].originModule).toBeUndefined();
  });

  it('shows the selected business and module, and asks a starter question as soon as it is tapped', async () => {
    const queries = await render(tree());
    expect(queries.getByText(`${fixtures.businessProfile.name} · Expense Insights`)).toBeTruthy();
    expect(queries.getAllByText(/Expense Insights/).length).toBeGreaterThan(0);
    expect(queries.queryByText(/Sample Sari-Sari|October 2026|demo/i)).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Ask: Which category is highest?' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledExactlyOnceWith('/ai/conversations', expect.objectContaining({
      businessProfileId: fixtures.businessProfile.id, originModule: 'Expense Insights', question: 'Which category is highest?',
    })));
    expect(await queries.findByText(/Stock is your largest recorded expense/)).toBeTruthy();
  });

  it('keeps an existing thread origin and draft across close, reopen and theme changes', async () => {
    const queries = await render(tree());
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    await fireEvent.changeText(queries.getByLabelText('Ask about your business'), 'A later question I have not sent');
    await act(async () => { setTheme('dark'); });
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('A later question I have not sent');
    await queries.rerender(tree('Dashboard', false));
    await queries.rerender(tree('Dashboard', true));
    expect(queries.getAllByText(/Expense Insights/).length).toBeGreaterThan(0);
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('A later question I have not sent');
    expect(queries.getByText(/Stock is your largest recorded expense/)).toBeTruthy();
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(apiGet.mock.calls.filter(([path]) => path === '/ai/conversations')).toHaveLength(1);
  });

  it('shows only the starters for the screen it was opened from', async () => {
    const queries = await render(tree('Spending Impact'));
    expect(queries.queryByRole('button', { name: 'Ask: Which category is highest?' })).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Ask: What if I spend ₱11,000.00 on a fridge?' }));
    await waitFor(() => expect(apiPost.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      businessProfileId: fixtures.businessProfile.id,
      originModule: 'Spending Impact',
      question: 'What if I spend ₱11,000.00 on a fridge?',
    })));
  });

  it('swaps in the starters picked from the owner data for this screen', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(path === '/ai/starters'
      ? { starters: [{ id: 'budget-over', text: 'Which category is over budget?' }] }
      : []));
    const queries = await render(tree('Budget Target'));
    await waitFor(() => expect(queries.getByRole('button', { name: 'Ask: Which category is over budget?' })).toBeTruthy());
    expect(apiGet).toHaveBeenCalledWith('/ai/starters', { businessProfileId: fixtures.businessProfile.id, module: 'Budget Target' });
    expect(queries.queryByRole('button', { name: 'Ask: Am I within my budget?' })).toBeNull();
  });

  it('settles on the fixed set at the deadline and ignores a late answer', async () => {
    let answer: (value: unknown) => void = () => undefined;
    apiGet.mockImplementation((path: string) => path === '/ai/starters'
      ? new Promise((resolve) => { answer = resolve; })
      : Promise.resolve([]));
    const queries = await render(tree('Budget Target'));
    expect(queries.queryByRole('button', { name: 'Ask: Am I within my budget?' })).toBeNull();
    await waitFor(() => expect(queries.getByRole('button', { name: 'Ask: Am I within my budget?' })).toBeTruthy(), { timeout: 2000 });
    await act(async () => { answer({ starters: [{ id: 'budget-over', text: 'Which category is over budget?' }] }); });
    expect(queries.queryByRole('button', { name: 'Ask: Which category is over budget?' })).toBeNull();
  });

  it('keeps the flag when its own question is tapped, and asks for that flag questions', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(path === '/ai/starters'
      ? { starters: [{ id: 'review-duplicate', text: 'Is this record entered twice?' }] }
      : []));
    const queries = await render(tree());
    await act(async () => { exposedChat.prepareQuestion('', undefined, { kind: 'finding', findingId: 51 }); });
    await fireEvent.press(await queries.findByRole('button', { name: 'Ask: Is this record entered twice?' }));
    expect(apiGet).toHaveBeenCalledWith('/ai/starters', expect.objectContaining({ findingId: 51 }));
    await waitFor(() => expect(apiPost.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      question: 'Is this record entered twice?',
      focus: { kind: 'finding', findingId: 51 },
    })));
  });

  it('clears replaced finding context when a different starter is explicitly selected', async () => {
    const queries = await render(tree());
    await act(async () => { exposedChat.prepareQuestion('Explain this finding', undefined, { kind: 'finding', findingId: 51 }); });
    await fireEvent.press(queries.getByRole('button', { name: 'Ask: Which category is highest?' }));
    await waitFor(() => expect(apiPost.mock.calls[0]?.[1].question).toBe('Which category is highest?'));
    expect(apiPost.mock.calls[0]?.[1]).not.toHaveProperty('focus');
  });

  it('asks a follow-up from the row above the composer, and edits a question from its long-press menu', async () => {
    const queries = await render(tree());
    await ask(queries);
    const question = chatMetadata.followUps[0]!;
    await fireEvent.press(await queries.findByRole('button', { name: `Ask: ${question}` }));
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ question })));
    await waitFor(() => expect(queries.getAllByText(/Stock is your largest recorded expense/)).toHaveLength(2));
    // No pencil any more: the menu is the way in.
    expect(queries.queryByRole('button', { name: 'Edit this question' })).toBeNull();
    await openMessageMenu(queries.getAllByHintText('Long press for options').at(-1)!);
    expect(queries.getByText(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/)).toBeTruthy();
    expect(queries.queryByRole('menuitem', { name: 'Select text' })).toBeNull();
    await fireEvent.press(queries.getByRole('menuitem', { name: 'Edit' }));
    // Back in the composer, to change and send as a new question.
    const composer = queries.getByLabelText('Ask about your business');
    expect(composer.props.value).toBe(question);
    expect(queries.queryByRole('menuitem', { name: 'Edit' })).toBeNull();

    await fireEvent.changeText(composer, 'What changed this week?');
    await fireEvent.press(queries.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ question: 'What changed this week?' })));
  });

  it('copies a question from its menu and an answer from the row under it', async () => {
    const { copied } = await import('expo-clipboard') as unknown as { copied: string[] };
    copied.length = 0;
    const queries = await render(tree());
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    await fireEvent.press(queries.getByRole('button', { name: 'Copy answer' }));
    await waitFor(() => expect(queries.getByRole('button', { name: 'Copied' })).toBeTruthy());
    expect(copied[0]).toMatch(/Stock is your largest recorded expense/);
    expect(copied[0]).not.toContain('**');

    await openMessageMenu(queries.getAllByHintText('Long press for options').at(-1)!);
    await fireEvent.press(queries.getByRole('menuitem', { name: 'Copy message' }));
    await waitFor(() => expect(copied).toHaveLength(2));
    expect(queries.queryByRole('menuitem', { name: 'Copy message' })).toBeNull();
  });

  it('tries another answer in place: no second question, same thread length', async () => {
    const queries = await render(tree());
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    const messagesBefore = exposedChat.getState().messages.length;
    apiPost.mockImplementationOnce(() => Promise.resolve(regenerated()));
    await fireEvent.press(queries.getByRole('button', { name: 'Try another answer' }));
    expect(await queries.findByText('Stock leads your costs this month.')).toBeTruthy();
    expect(apiPost).toHaveBeenLastCalledWith('/ai/conversations/17/messages/102/regenerate', {
      businessProfileId: fixtures.businessProfile.id, idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/),
    });
    expect(queries.getAllByLabelText(/^Your question:/)).toHaveLength(1);
    expect(exposedChat.getState().messages).toHaveLength(messagesBefore);
    expect(queries.queryByText(/Stock is your largest recorded expense/)).toBeNull();
    expect(queries.getByLabelText('Answer 2 of 2')).toBeTruthy();
  });

  it('saves explicit feedback', async () => {
    const queries = await render(tree());
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    await fireEvent.press(queries.getByRole('button', { name: 'Helpful' }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledExactlyOnceWith('/ai/conversations/17/messages/102/feedback', { feedback: 'up', businessProfileId: fixtures.businessProfile.id }));
    expect(queries.getByRole('button', { name: 'Helpful', selected: true })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Helpful' }));
    await waitFor(() => expect(apiPut).toHaveBeenLastCalledWith('/ai/conversations/17/messages/102/feedback', { feedback: null, businessProfileId: fixtures.businessProfile.id }));
  });

  it('keeps the failed original question and a newer draft separate while retrying', async () => {
    const first = deferred<ChatSendResponse>();
    const retry = deferred<ChatSendResponse>();
    apiPost.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    mockMissingSendStatus();
    const queries = await render(tree());
    await ask(queries, 'Original expense question');
    // While Fin works, the send button is Stop.
    expect(queries.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(queries.getByRole('button', { name: 'Chat history', disabled: false })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'New chat', disabled: false }));
    expect(exposedChat.getState().pendingSend?.body).toEqual(apiPost.mock.calls[0]?.[1]);
    expect(apiPost).toHaveBeenCalledTimes(1);
    await fireEvent.changeText(queries.getByLabelText('Ask about your business'), 'Unsent next question');
    await act(async () => { first.reject(new Error('Network unavailable')); await first.promise.catch(() => undefined); });
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('Unsent next question');
    expect(queries.getByText(/FinSight did not confirm whether this question finished/)).toBeTruthy();
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(apiGet.mock.calls.filter(([path]) => String(path).startsWith('/ai/send-requests/'))).toHaveLength(0);
    await fireEvent.press(queries.getByRole('button', { name: 'Retry question' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiGet).toHaveBeenCalledWith(`/ai/send-requests/${apiPost.mock.calls[0]?.[1].idempotencyKey}`, { businessProfileId: fixtures.businessProfile.id });
    expect(apiPost.mock.calls[1]?.[1]).toEqual(apiPost.mock.calls[0]?.[1]);
    expect(apiPost.mock.calls[1]?.[1].question).toBe('Original expense question');
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('Unsent next question');
    await act(async () => { retry.resolve(chatResponse('Original expense question')); await retry.promise; });
    expect(queries.queryByRole('button', { name: 'Retry question' })).toBeNull();
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('Unsent next question');
    expect(exposedChat.getState().activeId).toBeNull();
    expect(exposedChat.getState().pendingSend).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(3));
    expect(apiPost.mock.calls[2]?.[1].question).toBe('Unsent next question');
    expect(apiPost.mock.calls[2]?.[1].idempotencyKey).not.toBe(apiPost.mock.calls[0]?.[1].idempotencyKey);
  });

  it('retries a focused failure with its original server context', async () => {
    const first = deferred<ChatSendResponse>();
    apiPost.mockReturnValueOnce(first.promise);
    mockMissingSendStatus();
    const queries = await render(tree());
    await act(async () => { exposedChat.prepareQuestion('Please explain this stock change', undefined, { kind: 'finding', findingId: 51 }); });
    await fireEvent.press(queries.getByRole('button', { name: 'Send' }));
    await act(async () => { first.reject(new Error('Connection interrupted')); await first.promise.catch(() => undefined); });
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('Please explain this stock change');
    expect(apiPost).toHaveBeenCalledTimes(1);
    await fireEvent.press(queries.getByRole('button', { name: 'Retry question' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiGet).toHaveBeenCalledWith(`/ai/send-requests/${apiPost.mock.calls[0]?.[1].idempotencyKey}`, { businessProfileId: fixtures.businessProfile.id });
    expect(apiPost.mock.calls[1]?.[1]).toEqual(apiPost.mock.calls[0]?.[1]);
    expect(apiPost.mock.calls[1]?.[1].focus).toEqual({ kind: 'finding', findingId: 51 });
  });

  it('does not treat a failed feedback save as a send failure', async () => {
    apiPut.mockRejectedValueOnce(new Error('Feedback could not be saved'));
    const queries = await render(tree());
    await ask(queries);
    await fireEvent.press(await queries.findByRole('button', { name: 'Helpful' }));
    expect(await queries.findByText('Feedback could not be saved')).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Retry question' })).toBeNull();
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'failure'])('drops a late %s after the selected business changes', async (outcome) => {
    const pending = deferred<ChatSendResponse>();
    apiPost.mockReturnValueOnce(pending.promise);
    const queries = await render(tree());
    await ask(queries, 'Private first-business question');
    selected = { ...fixtures.businessProfile, id: 2, name: 'Second business' };
    await queries.rerender(tree());
    await act(async () => {
      if (outcome === 'success') pending.resolve(chatResponse('Private first-business question'));
      else pending.reject(new Error('Old business send failed'));
      await pending.promise.catch(() => undefined);
    });
    expect(queries.getByText(/^Second business · /)).toBeTruthy();
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('');
    expect(queries.queryByText(/Private first-business question|Stock is your largest recorded expense|Old business send failed/)).toBeNull();
    expect(queries.queryByRole('button', { name: 'Retry question' })).toBeNull();
  });

  it('does not restore an obsolete draft after switching away from and back to a business', async () => {
    const pending = deferred<ChatSendResponse>();
    apiPost.mockReturnValueOnce(pending.promise);
    const queries = await render(tree());
    await ask(queries, 'Old activation question');
    await fireEvent.changeText(queries.getByLabelText('Ask about your business'), 'Draft from old activation');
    selected = { ...fixtures.businessProfile, id: 2, name: 'Second business' };
    await queries.rerender(tree());
    selected = fixtures.businessProfile;
    await queries.rerender(tree());
    await act(async () => { pending.resolve(chatResponse('Old activation question')); await pending.promise; });
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('');
    expect(queries.queryByText(/Old activation question|Draft from old activation|Stock is your largest recorded expense/)).toBeNull();
    expect(queries.queryByRole('button', { name: 'Retry question' })).toBeNull();
  });

  it('keeps provider-unavailable, parsed-amount and trimmed-answer disclosures', async () => {
    apiPost.mockResolvedValueOnce(chatResponse('What if I spend 11000?', {
      provider: 'unavailable', detectedAmount: 11000,
      assistantMessage: {
        ...chatResponse().assistantMessage,
        metadata: { ...chatMetadata, amountCheck: 'trimmed' },
      },
    }));
    const queries = await render(tree('Spending Impact'));
    await ask(queries, 'What if I spend 11000?');
    expect(await queries.findByText(/unreachable right now.*placeholder/)).toBeTruthy();
    expect(queries.getByText(/FinSight read ₱11,000\.00/)).toBeTruthy();
    expect(queries.getByText(/Part of this answer was removed/)).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Retry question' })).toBeNull();
  });

  it('returns from history without clearing the composer or sending a question', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(path === '/ai/conversations' ? [chatConversation] : []));
    const queries = await render(tree());
    await fireEvent.changeText(queries.getByLabelText('Ask about your business'), 'Keep this draft');
    await fireEvent.press(queries.getByRole('button', { name: 'Chat history' }));
    expect(queries.queryByLabelText('Ask about your business')).toBeNull();
    expect(await queries.findByRole('button', { name: 'Open conversation: Review stock purchases' })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Back to this conversation' }));
    expect(queries.getByLabelText('Ask about your business').props.value).toBe('Keep this draft');
    expect(apiPost).not.toHaveBeenCalled();
  });
});

describe('Ask FinSight answer versions', () => {
  async function openSaved() {
    apiGet.mockImplementation((path: string) => Promise.resolve(path === '/ai/conversations/17' ? threeAnswers() : []));
    const queries = await render(tree());
    await act(async () => { await exposedChat.selectConversation(17); });
    await queries.findByText('Answer three');
    return queries;
  }

  it('switches between answers from local data, saves the choice, and disables the arrows at the ends', async () => {
    apiPatch.mockImplementation((path: string) => Promise.resolve({ replyToId: 40, activeMessageId: Number(path.split('/')[5]), versionIndex: 2, versionCount: 3 }));
    const queries = await openSaved();
    expect(queries.getByLabelText('Answer 3 of 3')).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Next answer', disabled: true })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Previous answer' }));
    expect(await queries.findByText('Answer two')).toBeTruthy();
    expect(queries.getByLabelText('Answer 2 of 3')).toBeTruthy();
    await waitFor(() => expect(apiPatch).toHaveBeenCalledExactlyOnceWith('/ai/conversations/17/messages/45/active', { businessProfileId: fixtures.businessProfile.id }));
    await fireEvent.press(queries.getByRole('button', { name: 'Previous answer' }));
    expect(await queries.findByText('Answer one')).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Previous answer', disabled: true })).toBeTruthy();
    // The follow-ups above the composer belong to the answer on screen.
    expect(queries.getByRole('button', { name: 'Ask: More about Answer one' })).toBeTruthy();
    // So does the rating.
    expect(queries.getByRole('button', { name: 'Helpful', selected: true })).toBeTruthy();
  });

  it('rates the answer on screen, not the one that was active', async () => {
    apiPatch.mockResolvedValue({ replyToId: 40, activeMessageId: 45, versionIndex: 2, versionCount: 3 });
    const queries = await openSaved();
    await fireEvent.press(queries.getByRole('button', { name: 'Previous answer' }));
    await queries.findByText('Answer two');
    await fireEvent.press(queries.getByRole('button', { name: 'Not helpful' }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledExactlyOnceWith('/ai/conversations/17/messages/45/feedback', { feedback: 'down', businessProfileId: fixtures.businessProfile.id }));
  });

  it('goes back to the saved answer with a short note when the switch is not saved', async () => {
    apiPatch.mockRejectedValue(new Error('Network unavailable'));
    const queries = await openSaved();
    await fireEvent.press(queries.getByRole('button', { name: 'Previous answer' }));
    expect(await queries.findByText(/^Couldn't switch answers\./)).toBeTruthy();
    expect(queries.getByText('Answer three')).toBeTruthy();
    expect(queries.getByLabelText('Answer 3 of 3')).toBeTruthy();
  });

  it('shows no switcher for a single answer', async () => {
    const queries = await render(tree());
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    expect(queries.queryByRole('button', { name: 'Previous answer' })).toBeNull();
    expect(queries.queryByRole('button', { name: 'Next answer' })).toBeNull();
  });
});

describe('Ask FinSight answer reveal', () => {
  const longAnswer = `**Stock** is your largest recorded expense. ${'Sales held steady across the month while stock purchases rose. '.repeat(30)}`.trim();
  const plain = longAnswer.replace(/\*\*/g, '');

  function answerWith(content: string) {
    apiPost.mockImplementationOnce((_path: string, body: { question: string }) => Promise.resolve(chatResponse(body.question, {
      assistantMessage: { ...chatResponse().assistantMessage, content },
    })));
  }

  it('shows the whole answer on a tap, and gives screen readers the full text once', async () => {
    reduceMotion = false;
    const announce = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    answerWith(longAnswer);
    const queries = await render(tree());
    await ask(queries);
    const card = await queries.findByLabelText(plain);
    await fireEvent.press(card);
    expect(queries.getByText(/Sales held steady[\s\S]*rose\.$/)).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Copy answer' })).toBeTruthy();
    expect(announce.mock.calls.filter(([text]) => text === plain)).toHaveLength(1);
  });

  it('shows the full answer at once under Reduce Motion', async () => {
    answerWith(longAnswer);
    const queries = await render(tree());
    await ask(queries);
    expect(await queries.findByText(/Sales held steady[\s\S]*rose\.$/)).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Copy answer' })).toBeTruthy();
  });

  it('does not animate a conversation opened from history', async () => {
    reduceMotion = false;
    const announce = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    apiGet.mockImplementation((path: string) => Promise.resolve(path === '/ai/conversations/17' ? threeAnswers() : []));
    const queries = await render(tree());
    await act(async () => { await exposedChat.selectConversation(17); });
    expect(await queries.findByText('Answer three')).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Copy answer' })).toBeTruthy();
    expect(announce.mock.calls.filter(([text]) => String(text).includes('Answer three'))).toHaveLength(0);
  });

  it('shows each new question at once with Fin working under it, not only the first', async () => {
    const queries = await render(tree());
    await ask(queries);
    await queries.findByText(/Stock is your largest recorded expense/);
    const pending = deferred<ChatSendResponse>();
    apiPost.mockReturnValueOnce(pending.promise);
    await ask(queries, 'A second question');
    expect(queries.getByLabelText('Your question: A second question')).toBeTruthy();
    expect(queries.getByLabelText('Fin is working on your answer')).toBeTruthy();
    await act(async () => { pending.resolve(chatResponse('A second question')); await pending.promise; });
    expect(queries.queryByLabelText('Fin is working on your answer')).toBeNull();
    expect(queries.getAllByLabelText('Your question: A second question')).toHaveLength(1);
  });

  it('stops waiting on request and says the server may still finish', async () => {
    const pending = deferred<ChatSendResponse>();
    apiPost.mockReturnValueOnce(pending.promise);
    const queries = await render(tree());
    await ask(queries, 'A slow question');
    await fireEvent.press(queries.getByRole('button', { name: 'Stop' }));
    expect(queries.getByText(/FinSight may still finish this answer/)).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Send', disabled: true })).toBeTruthy();
    await act(async () => { pending.resolve(chatResponse('A slow question')); await pending.promise; });
    expect(queries.queryByText(/Stock is your largest recorded expense/)).toBeNull();
  });
});
