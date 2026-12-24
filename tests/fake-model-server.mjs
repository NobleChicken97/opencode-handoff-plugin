#!/usr/bin/env node
/**
 * Dependency-free OpenAI-compatible chat-completions server for deterministic
 * end-to-end tests.
 *
 * OpenCode is configured with a custom provider that points its `baseURL` here.
 * Every chat-completions request body is recorded so tests can assert on the
 * exact system context OpenCode sent (including the plugin's handoff) without
 * calling a real model.
 *
 * The response script is driven by markers in the last user message:
 *
 * - `TOOLTEST` on a request with the `read` tool asks for `read tasks.js` first,
 *   then answers with plain text after the tool result comes back.
 * - `SUBAGENTTEST` on a request with the `subagent` tool asks OpenCode to spawn
 *   an `explore` subagent; the child prompt carries `CHILD-QUESTION`.
 * - Anything else gets a plain text answer.
 *
 * The server is an ordinary Node module imported by the e2e suite; it is also
 * runnable on its own (prints the chosen port) for manual debugging.
 */
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

export const MODEL_ID = 'fake-model'
export const CHILD_PROMPT_MARKER = 'CHILD-QUESTION'
const TOOL_PROMPT_MARKER = 'TOOLTEST'
const SUBAGENT_PROMPT_MARKER = 'SUBAGENTTEST'

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part.text === 'string') return part.text
      if (part && typeof part.content === 'string') return part.content
      return ''
    })
    .join('')
}

function bodyOf(recordOrBody) {
  if (!recordOrBody || typeof recordOrBody !== 'object') return {}
  if (recordOrBody.body && typeof recordOrBody.body === 'object') return recordOrBody.body
  return recordOrBody
}

/** Message text for one chat-completions message. */
export function messageText(message) {
  if (!message || typeof message !== 'object') return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) return contentText(message.content)
  return ''
}

/** Text of every system/developer instruction sent in a request body. */
export function systemText(recordOrBody) {
  const body = bodyOf(recordOrBody)
  const parts = []
  if (typeof body.instructions === 'string') parts.push(body.instructions)
  if (typeof body.system === 'string') parts.push(body.system)
  const messages = Array.isArray(body.messages) ? body.messages : []
  for (const message of messages) {
    if (message && (message.role === 'system' || message.role === 'developer')) {
      parts.push(messageText(message))
    }
  }
  return parts.join('\n')
}

/** Text of the last user message in a chat-completions request body. */
export function lastUserText(recordOrBody) {
  const body = bodyOf(recordOrBody)
  const messages = Array.isArray(body.messages) ? body.messages : []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message && message.role === 'user') return messageText(message)
  }
  return ''
}

/** Names of the tools offered in a request body. */
export function toolNames(recordOrBody) {
  const body = bodyOf(recordOrBody)
  const tools = Array.isArray(body.tools) ? body.tools : []
  return tools
    .map((tool) => tool?.function?.name ?? tool?.name)
    .filter((name) => typeof name === 'string')
}

/** Whether OpenCode sent tool definitions, i.e. this is an agent-loop request. */
export function isAgentRequest(recordOrBody) {
  return toolNames(recordOrBody).length > 0
}

/** Whether a request body is a chat-completions call (not a models lookup). */
export function isChatRequest(recordOrBody) {
  const body = bodyOf(recordOrBody)
  return Array.isArray(body.messages)
}

function decideResponse(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const last = messages[messages.length - 1]
  const lastRole = last?.role ?? ''
  const userText = lastUserText(body)
  const tools = toolNames(body)

  if (
    lastRole === 'user' &&
    tools.includes('subagent') &&
    userText.includes(SUBAGENT_PROMPT_MARKER)
  ) {
    return {
      kind: 'tool',
      name: 'subagent',
      args: {
        agent: 'explore',
        description: 'Check handoff in child session',
        prompt: `${CHILD_PROMPT_MARKER}: report the PROJECT HANDOFF marker in your context.`,
      },
    }
  }

  if (lastRole === 'user' && tools.includes('read') && userText.includes(TOOL_PROMPT_MARKER)) {
    return { kind: 'tool', name: 'read', args: { path: 'tasks.js' } }
  }

  if (userText.includes(CHILD_PROMPT_MARKER)) return { kind: 'text', text: 'CHILD-ANSWER' }
  if (userText.includes(TOOL_PROMPT_MARKER)) return { kind: 'text', text: 'TOOL-DONE' }
  if (userText.includes(SUBAGENT_PROMPT_MARKER)) return { kind: 'text', text: 'SUBAGENT-DONE' }
  return { kind: 'text', text: 'FAKE-MODEL-OK' }
}

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function writeChatResponse(req, res, body, response, requestNumber) {
  const model = typeof body.model === 'string' && body.model ? body.model : MODEL_ID
  const id = `chatcmpl-fake-${requestNumber}`
  const created = Math.floor(Date.now() / 1000)

  if (body.stream === true) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    const sendChunk = (delta, finishReason, extra = {}) => {
      const chunk = {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...extra,
      }
      res.write(`data: ${JSON.stringify(chunk)}\n\n`)
    }
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    if (response.kind === 'tool') {
      sendChunk(
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              index: 0,
              id: `call_fake_${requestNumber}`,
              type: 'function',
              function: { name: response.name, arguments: JSON.stringify(response.args) },
            },
          ],
        },
        null,
      )
      sendChunk({}, 'tool_calls', { usage })
    } else {
      sendChunk({ role: 'assistant', content: response.text }, null)
      sendChunk({}, 'stop', { usage })
    }
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  const message =
    response.kind === 'tool'
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: `call_fake_${requestNumber}`,
              type: 'function',
              function: { name: response.name, arguments: JSON.stringify(response.args) },
            },
          ],
        }
      : { role: 'assistant', content: response.text }
  writeJson(res, 200, {
    id,
    object: 'chat.completion',
    created,
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: response.kind === 'tool' ? 'tool_calls' : 'stop',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  })
}

/**
 * Start the fake server on an ephemeral loopback port.
 *
 * @returns {Promise<{
 *   port: number,
 *   baseURL: string,
 *   requests: Array<{ method: string, url: string, body: any, receivedAt: number }>,
 *   otherRequests: Array<{ method: string, url: string, receivedAt: number }>,
 *   reset: () => void,
 *   close: () => Promise<void>
 * }>}
 */
export async function startFakeModelServer({ host = '127.0.0.1' } = {}) {
  const requests = []
  const otherRequests = []
  let requestNumber = 0

  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      const url = req.url ?? '/'
      const method = req.method ?? 'GET'

      if (method === 'GET' && url.split('?')[0].endsWith('/models')) {
        otherRequests.push({ method, url, receivedAt: Date.now() })
        writeJson(res, 200, {
          object: 'list',
          data: [{ id: MODEL_ID, object: 'model' }],
        })
        return
      }

      if (method === 'POST' && url.split('?')[0].endsWith('/chat/completions')) {
        let body = null
        try {
          body = JSON.parse(raw)
        } catch {
          otherRequests.push({ method, url, receivedAt: Date.now() })
          writeJson(res, 400, { error: { message: 'invalid JSON body' } })
          return
        }
        requestNumber += 1
        requests.push({ method, url, body, receivedAt: Date.now() })
        writeChatResponse(req, res, body, decideResponse(body), requestNumber)
        return
      }

      otherRequests.push({ method, url, receivedAt: Date.now() })
      writeJson(res, 404, { error: { message: `not found: ${method} ${url}` } })
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    baseURL: `http://${host}:${port}/v1`,
    requests,
    otherRequests,
    reset() {
      requests.length = 0
      otherRequests.length = 0
      requestNumber = 0
    },
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}

const isDirectRun =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]

if (isDirectRun) {
  const server = await startFakeModelServer()
  console.log(`fake model server listening on ${server.baseURL}`)
  const stop = async () => {
    await server.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
