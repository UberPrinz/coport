import { setTimeout as delay } from 'node:timers/promises'

export async function waitFor (callback, timeout = 12000) {
    const end = Date.now() + timeout
    let lastError
    while (Date.now() < end) {
        try {
            const result = await callback()
            if (result) return result
        } catch (error) {
            lastError = error
        }
        await delay(75)
    }
    throw new Error('Timed out waiting for the isolated Coport window', { cause: lastError })
}

export async function renderer (port) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    return targets.find(target => target.type === 'page' && target.url.startsWith('file:'))
}

export async function devtools (target, method, params, commandTimeout = 3000) {
    const connection = await watch(target)
    try {
        return await connection.send(method, params, commandTimeout)
    } finally {
        connection.close()
    }
}

export async function watch (target, onEvent = () => {}) {
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    const pending = new Map()
    let nextId = 0
    let failure
    function fail (error) {
        failure ??= error
        for (const { reject } of pending.values()) reject(failure)
    }
    socket.addEventListener('error', () => fail(new Error('Renderer connection failed')))
    socket.addEventListener('close', () => fail(new Error('Renderer connection closed')))
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data)
        if (message.method) {
            onEvent(message)
            return
        }
        const reply = pending.get(message.id)
        if (message.error) reply?.reject(new Error(JSON.stringify(message.error)))
        else reply?.resolve(message.result)
    })
    let timeout
    try {
        await new Promise((resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Renderer connection timed out')), 2000)
            socket.addEventListener('open', resolve, { once: true })
            socket.addEventListener('error', () => reject(failure), { once: true })
            socket.addEventListener('close', () => reject(failure), { once: true })
        })
    } catch (error) {
        socket.close()
        throw error
    } finally {
        clearTimeout(timeout)
    }
    return {
        async send (method, params, commandTimeout = 3000) {
            if (failure) throw failure
            const id = ++nextId
            let timeout
            try {
                return await new Promise((resolve, reject) => {
                    pending.set(id, { resolve, reject })
                    timeout = setTimeout(() => reject(new Error(`Renderer command timed out: ${method}`)), commandTimeout)
                    socket.send(JSON.stringify({ id, method, params }))
                })
            } finally {
                clearTimeout(timeout)
                pending.delete(id)
            }
        },
        close: () => socket.close(),
    }
}

export async function evaluate (target, expression, commandTimeout) {
    const result = await devtools(target, 'Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true,
    }, commandTimeout)
    if (result.exceptionDetails) {
        throw new Error(JSON.stringify(result.exceptionDetails))
    }
    return result.result.value
}
