import { useMemo, useRef } from 'react'

/**
 * 把一组回调包成「引用恒定、行为最新」的替身，用于让子组件的 memo 真正生效。
 *
 * 场景：一个大列表把十几个回调逐个传给每张卡片，而这些回调在父组件里是普通函数
 * （每次渲染都是新引用）。于是卡片上 memo 的比较必然失败，任何一次父渲染都会
 * 重渲染全部卡片 —— 上百张缩略图一起重算，正是拖动手感发卡的原因之一。
 *
 * 这里返回的对象只在挂载时创建一次，方法调用时才去读取最新一版的真实回调，
 * 因此既保住了引用恒定（memo 有效），又不会读到过期闭包（行为正确）。
 * 代价是调用多一层间接，对交互回调而言可忽略。
 */
export function useStableHandlers<T extends Record<string, (...args: never[]) => unknown>>(
  handlers: T,
): T {
  const latestRef = useRef(handlers)
  latestRef.current = handlers

  return useMemo(() => {
    const stable = {} as Record<string, (...args: never[]) => unknown>
    for (const key of Object.keys(handlers)) {
      stable[key] = (...args: never[]) => (latestRef.current[key] as (...a: never[]) => unknown)(...args)
    }
    return stable as T
    // 只创建一次：注册表来自首次渲染的键集合，之后只更新 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
