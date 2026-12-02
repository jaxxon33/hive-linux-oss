/** Bind async callbacks to the connection on which their view was opened.
 * A detached view or delayed save must not invoke an operation after a switch. */
export function bindConnection<T extends object>(commands: T, active: () => boolean): T {
  const changed = () => new Error('The server changed. Reopen this action on the selected server.')
  return new Proxy(commands, {
    get(target, property) {
      const method = Reflect.get(target, property)
      if (typeof method !== 'function') return method
      return (...args: unknown[]) => {
        if (!active()) return Promise.reject(changed())
        return Promise.resolve(Reflect.apply(method, target, args)).then(value => {
          if (!active()) throw changed()
          return value
        })
      }
    },
  })
}
