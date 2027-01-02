import { useEffect, useState } from 'react';
import type { UploadFile } from 'antd';
import { useMount, useReactive, useRequest, useSessionStorageState, useUnmount } from 'ahooks';
import type { ModelProvider, PlanStep, ToolProgress } from '@yt-agent/types';
import { isNotFound, showError } from '@/utils/request';
import {
  undoMemory,
  deleteMemory,
  createSession,
  getChatModels,
  getChats,
  type SessionMessage,
} from '@/services/sessions';
import { cancelPromptJob, submitPromptJob } from '@/services/jobs';
import { attachmentCards, uploadAttachments } from '@/services/attachments';
import { readMessages, watchReply, type ChatMessage } from '@/services/chat';

interface ChatRun {
  key: string; // 本轮预览气泡的标识
  controller: AbortController;
  job_id?: string;
  tools?: ToolProgress[];
  plan?: PlanStep[];
  stopping: boolean;
  uploading?: boolean;
}

interface Chat {
  reference?: { id: string; name: string };
  draft: string; // 输入草稿
  attachments?: UploadFile[]; // 本地附件随会话草稿保留，不写入浏览器存储。
  messages: ChatMessage[]; // 消息列表
  usage?: SessionMessage['usage'];
  run?: ChatRun;
}

type ModelChoices = Record<string, ModelProvider | undefined>;

/** 每个标签页独立记住各会话的模型，空 ID 对应尚未发送的草稿。 */
function useChatModels(id: string) {
  const { data: models = [] } = useRequest(getChatModels);
  const [choices, setChoices] = useSessionStorageState<ModelChoices>('yt-agent:models', { defaultValue: {} });
  const model = models.find((item) => item.provider === choices[id]) ?? models.find((item) => item.available);

  function updateModels(changes: ModelChoices) {
    setChoices((saved) => ({ ...saved, ...changes }));
  }

  return { models, model, updateModels };
}

function createRun(saved?: SessionMessage['run']): ChatRun {
  return { key: crypto.randomUUID(), controller: new AbortController(), stopping: false, ...saved };
}

/** 新提交和刷新恢复共用同一个订阅流程。提问已经在消息列表中。 */
async function followReply(id: string, chat: Chat) {
  const { run, messages } = chat;
  if (!run?.job_id) return;
  const { signal } = run.controller;
  try {
    let previous = '';
    const failure = await watchReply(id, run.job_id, signal, (content, tools, plan) => {
      if (plan) run.plan = plan;
      if (tools) run.tools = tools;
      if (content === previous) return;
      previous = content;
      chat.messages = content ? [...messages, { key: run.key, role: 'assistant', content }] : messages;
    });
    signal.throwIfAborted();
    if (failure) showError(failure);
    const history = await readMessages(id);
    if (!signal.aborted) {
      chat.messages = history.messages;
      chat.usage = history.usage;
    }
  } catch (error) {
    if (!signal.aborted) showError(error);
  } finally {
    if (chat.run === run) chat.run = undefined;
  }
}

async function requestStop(id: string, run: ChatRun) {
  if (!run.job_id) return;
  try {
    await cancelPromptJob(id, run.job_id);
  } catch (error) {
    run.stopping = false;
    showError(error);
  }
}

/**
 * 管理聊天状态，切换会话时保留草稿和正在接收的回复。
 */
export default function useChat() {
  const [resumeId, setResumeId] = useSessionStorageState('yt-agent:running-chat', { defaultValue: '' });
  const [session_id, setSessionId] = useState(resumeId);
  const recent = useRequest(getChats);
  const { models, model, updateModels } = useChatModels(session_id);
  const chats = useReactive<Record<string, Chat>>({ '': { draft: '', messages: [] } });
  const chat = chats[session_id];

  function clearMemory(id: string) {
    for (const item of Object.values(chats)) {
      for (const { execution } of item.messages) {
        if (execution?.memory_event?.id === id) delete execution.memory_event;
      }
    }
  }

  function selectModel(provider: ModelProvider) {
    if (!chat?.run) updateModels({ [session_id]: provider });
  }

  useUnmount(() => Object.values(chats).forEach((item) => item.run?.controller.abort()));

  function handleCancel() {
    const run = chat?.run;
    if (!run || run.stopping) return;
    run.stopping = true;
    if (run.uploading) run.controller.abort();
    void requestStop(session_id, run);
  }

  const history = useRequest(readMessages, {
    manual: true,
    onSuccess({ messages, run, usage }, [id]) {
      chats[id] = {
        reference: chats[id]?.reference,
        draft: chats[id]?.draft ?? '',
        attachments: chats[id]?.attachments,
        messages,
        usage,
      };
      if (run) {
        updateModels({ [id]: run.provider });
        chats[id].run = createRun(run);
        void followReply(id, chats[id]);
      }
    },
    onError(error, [id]) {
      if (id === resumeId && isNotFound(error)) return setSessionId('');
      showError(error);
    },
  });

  useMount(() => {
    if (session_id) history.run(session_id);
  });

  // 只在当前标签页记住正在查看的任务，正文和运行状态始终由服务端恢复。
  useEffect(() => {
    if (chat) setResumeId(chat.run ? session_id : '');
  }, [session_id, chat, chat?.run, setResumeId]);

  /**
   * 打开会话。正在生成的消息由当前连接维护。
   */
  function handleSelect(id: string) {
    history.cancel();
    setSessionId(id);
    if (id && !chats[id]?.run) history.run(id);
  }

  /**
   * 清理已删除会话的草稿和历史，保留其他会话的请求与选中状态。
   * @param id 已删除的会话 ID。
   */
  function handleDeleted(id: string) {
    if (session_id === id) handleSelect('');
    delete chats[id];
    updateModels({ [id]: undefined });
    recent.mutate((items) => items?.filter((item) => item.session_id !== id));
    // 最近聊天只显示前 20 条，删除后补齐下一条。
    recent.refresh();
  }

  /**
   * 首次发送时创建会话，收到完整回复后同步数据库记录。
   */
  async function handleSubmit(value: string) {
    const prompt = value.trim();
    if (!prompt || !chat || chat.run || history.loading || !model?.available) return;

    chat.run = createRun();
    const run = chat.run;
    const { signal } = run.controller;
    const files = chat.attachments ?? [];
    const reference = chat.reference;
    chat.reference = undefined;
    chat.draft = '';
    chat.attachments = [];

    const base = chat.messages;
    try {
      const user: ChatMessage = {
        key: crypto.randomUUID(),
        role: 'user',
        content: prompt,
        reference_name: reference?.name,
        attachments: attachmentCards(files),
      };
      chat.messages = [...base, user];
      let id = session_id;
      if (!id) {
        id = (await createSession()).id;
        signal.throwIfAborted();
        chats[id] = chat;
        chats[''] = { draft: '', messages: [] };
        updateModels({ [id]: model.provider, '': undefined });
        setSessionId((selected) => selected || id);
        if (run.stopping) return;
      }

      run.uploading = files.length > 0;
      const attachments = files.length ? await uploadAttachments(id, files, signal) : [];
      run.uploading = false;
      signal.throwIfAborted();
      const res = await submitPromptJob(id, prompt, model.provider, attachments, reference?.id);
      if (!res.data?.job_id) throw new Error('提交失败');
      run.job_id = res.data.job_id;
      // 提交在途时点击停止，等服务端返回任务 ID 后再发取消请求。
      if (run.stopping) void requestStop(id, run);
      signal.throwIfAborted();
      if (!base.length) recent.refresh();
      void followReply(id, chat);
    } catch (error) {
      if (!signal.aborted) showError(error);
      if (run.uploading) run.controller.abort();
    } finally {
      if (!run.job_id) {
        chat.messages = base;
        chat.draft ||= prompt;
        chat.reference ||= reference;
        if (files.length) chat.attachments = files;
        chat.run = undefined;
      }
    }
  }

  // 新会话的标题尚未返回时，先展示首条提问。
  const title = recent.data?.find((item) => item.session_id === session_id)?.title || chat?.messages[0]?.content;

  return {
    session_id,
    title: session_id ? title || '新会话' : '',
    recent,
    model,
    models,
    selectModel,
    handleSelect,
    handleDeleted,
    async handleMemory(message_id: string) {
      const reply = chats[session_id]?.messages.find(({ key }) => key === message_id);
      const event = reply?.execution?.memory_event;
      if (!event) return;
      if (event.action === 'forget') await deleteMemory(event.id);
      else await undoMemory(session_id, message_id);
      clearMemory(event.id);
    },
    clearMemory,
    isRunning: (id: string) => Boolean(chats[id]?.run),
    handleSubmit,
    reference: chat?.reference,
    setReference: (reference?: Chat['reference']) => {
      if (chat) chat.reference = reference;
    },
    attachments: chat?.attachments ?? [],
    setAttachments: (files: UploadFile[]) => {
      if (chat) chat.attachments = files;
    },
    prompt: chat?.draft ?? '',
    messages: chat?.messages ?? [],
    usage: chat?.usage,
    streaming_key: chat?.run?.key,
    plan: chat?.run?.stopping ? undefined : chat?.run?.plan,
    tools: chat?.run?.stopping ? undefined : chat?.run?.tools,
    loading: Boolean(chat?.run),
    loadingMessages: history.loading,
    historyFailed: history.params[0] === session_id && Boolean(history.error),
    setPrompt: (value: string) => {
      if (chat) chat.draft = value;
    },
    stopping: Boolean(chat?.run?.stopping),
    handleCancel,
  };
}
