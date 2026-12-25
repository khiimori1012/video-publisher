if (typeof module === 'undefined' || !module.exports) throw new Error('已停用，请用手机取件');
// Video Publisher · 小红书视频伴侣 · 本地工作台安全桥接脚本（仅注入 127.0.0.1 / localhost，run_at: document_start）
(function initXhsVideoHelperBridge() {
  const CHANNEL = 'video-pub-xhs-helper';
  const BRIDGE_PORT_NAME = 'video-pub-xhs-bridge';
  const VERSION = '0.1.0';
  const ACTIONS = {
    PING: 'VIDEO_PUB_XHS_HELPER_PING',
    FILL: 'VIDEO_PUB_XHS_HELPER_FILL',
    PROGRESS: 'VIDEO_PUB_XHS_HELPER_PROGRESS',
  };

  function isLocalPageOrigin() {
    try {
      const host = window.location && window.location.hostname;
      return host === '127.0.0.1' || host === 'localhost';
    } catch {
      return false;
    }
  }

  function postBridgeMessage(targetOrigin, payload) {
    window.postMessage(
      {
        channel: CHANNEL,
        version: VERSION,
        draftOnly: true,
        ...payload,
      },
      targetOrigin || window.location.origin,
    );
  }

  function handleWindowMessage(event) {
    // 严格只接受当前窗口同源页面发出的消息，拒绝 iframe 与跨站消息
    if (event.source !== window) return;
    if (!isLocalPageOrigin()) return;
    if (event.origin && window.location && event.origin !== window.location.origin) return;

    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type !== 'request') return;
    if (msg.channel !== CHANNEL) return;

    const action = msg.action;
    if (action !== ACTIONS.PING && action !== ACTIONS.FILL) return;

    const traceId = typeof msg.traceId === 'string' ? msg.traceId : '';
    const replyOrigin = window.location.origin;

    if (action === ACTIONS.FILL) {
      const data = msg.data;
      if (!data || typeof data !== 'object' || data.isAutoPublish !== false || data.draftOnly !== true) {
        postBridgeMessage(replyOrigin, {
          type: 'response',
          traceId,
          action,
          ok: false,
          code: 'DRAFT_ONLY_VIOLATION',
          message: '安全红线拦截：小红书视频伴侣仅允许填表暂存，必须锁定 draftOnly 与非自动发布',
        });
        return;
      }
    }

    if (typeof chrome === 'undefined' || !chrome.runtime) {
      postBridgeMessage(replyOrigin, {
        type: 'response',
        traceId,
        action,
        ok: false,
        code: 'RUNTIME_UNAVAILABLE',
        message: '伴侣扩展运行环境不可用，请刷新本页或重新加载扩展后重试',
      });
      return;
    }

    if (action === ACTIONS.PING) {
      try {
        chrome.runtime.sendMessage({ channel: CHANNEL, action }, (response) => {
          const runtimeErr = chrome.runtime && chrome.runtime.lastError;
          if (runtimeErr) {
            postBridgeMessage(replyOrigin, {
              type: 'response',
              traceId,
              action,
              ok: false,
              code: 'EXTENSION_RUNTIME_ERROR',
              message: `伴侣扩展通信失败（${runtimeErr.message || '请刷新页面后重试'}）`,
            });
            return;
          }
          postBridgeMessage(replyOrigin, {
            type: 'response',
            traceId,
            action,
            ...(response && typeof response === 'object' ? response : { ok: false, code: 'EMPTY_RESPONSE' }),
          });
        });
      } catch (err) {
        postBridgeMessage(replyOrigin, {
          type: 'response',
          traceId,
          action,
          ok: false,
          code: 'EXTENSION_CONTEXT_INVALIDATED',
          message: `伴侣扩展已重载，请先刷新本页后重试（${err && err.message ? err.message : 'context invalidated'}）`,
        });
      }
      return;
    }

    // FILL 走长连接 Port，支持 2MB 分块传片实时进度回传
    if (typeof chrome.runtime.connect === 'function') {
      try {
        const port = chrome.runtime.connect({ name: BRIDGE_PORT_NAME });
        let settled = false;

        port.onMessage.addListener((resp) => {
          if (!resp || typeof resp !== 'object') return;
          if (resp.type === 'progress') {
            postBridgeMessage(replyOrigin, {
              type: 'progress',
              traceId,
              action: ACTIONS.PROGRESS,
              percent: resp.percent,
              transferredBytes: resp.transferredBytes,
              totalBytes: resp.totalBytes,
              phase: resp.phase || 'streaming',
              message: resp.message || '',
            });
            return;
          }
          if (resp.type === 'response') {
            settled = true;
            postBridgeMessage(replyOrigin, {
              type: 'response',
              traceId,
              action,
              ...resp,
            });
            try {
              port.disconnect();
            } catch {
              // 忽略断开异常
            }
          }
        });

        port.onDisconnect.addListener(() => {
          if (!settled) {
            settled = true;
            const errMsg = (chrome.runtime && chrome.runtime.lastError && chrome.runtime.lastError.message) || '通道意外中断';
            postBridgeMessage(replyOrigin, {
              type: 'response',
              traceId,
              action,
              ok: false,
              code: 'BRIDGE_DISCONNECTED',
              message: `小红书视频伴侣连接中断（${errMsg}），请点重试`,
            });
          }
        });

        port.postMessage({
          channel: CHANNEL,
          action,
          traceId,
          payload: msg.data,
        });
        return;
      } catch (err) {
        postBridgeMessage(replyOrigin, {
          type: 'response',
          traceId,
          action,
          ok: false,
          code: 'EXTENSION_CONTEXT_INVALIDATED',
          message: `伴侣扩展已重载，请先刷新本页后重试（${err && err.message ? err.message : 'connect failed'}）`,
        });
        return;
      }
    }

    // 兜底：无 connect 时回退 sendMessage
    chrome.runtime.sendMessage({ channel: CHANNEL, action, payload: msg.data }, (response) => {
      postBridgeMessage(replyOrigin, {
        type: 'response',
        traceId,
        action,
        ...(response && typeof response === 'object' ? response : { ok: false, code: 'EMPTY_RESPONSE' }),
      });
    });
  }

  // 停用浏览器入口，不注册任何监听。以下仅供离线回归。
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      CHANNEL,
      BRIDGE_PORT_NAME,
      VERSION,
      ACTIONS,
      handleWindowMessage,
    };
  }
})();
