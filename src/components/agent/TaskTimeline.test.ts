import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseStepObservation } from '@/utils/taskStep'
import TaskTimeline from './TaskTimeline.vue'

const steps = [
  { id: 'a', seq: 1, tool: 'ticket.search', title: '检索工单', status: 'DONE', at: 100,
    observation: '{"total":3,"token":"hidden-value"}' },
  { id: 'b', seq: 2, tool: 'kb.search', title: '查手册', status: 'DONE', at: 1600,
    observation: '{"chunks":[{"content":"private-text"}]}' },
  { id: 'c', seq: 3, tool: 'ticket.comment', title: '写备注', status: 'FAILED', at: 1550,
    observation: '错误：secret-value' },
]
const render = () => mount(TaskTimeline, {
  props: { steps, canReplay: true },
  global: { stubs: {
    'a-timeline': { template: '<div><slot /></div>' },
    'a-timeline-item': { template: '<div><slot /></div>' },
  } },
})

describe('任务执行步骤', () => {
  afterEach(() => vi.useRealTimers())

  it('定位失败步骤时暂停回放并在多个失败之间循环', async () => {
    vi.useFakeTimers()
    const wrapper = render()
    await wrapper.setProps({ steps: [{ ...steps[0]!, status: 'FAILED' }, ...steps.slice(1)] })
    await wrapper.get('.play').trigger('click')
    await wrapper.get('.locate').trigger('click')
    expect(wrapper.get('.detail').text()).toContain('第 3 步')
    expect(wrapper.text()).not.toContain('secret-value')
    expect(vi.getTimerCount()).toBe(0)
    await wrapper.get('.locate').trigger('click')
    expect(wrapper.get('.detail').text()).toContain('第 1 步')
    wrapper.unmount()
  })

  it('按记录逐步播放，支持暂停、定位、自动停止及从头回放', async () => {
    vi.useFakeTimers()
    const wrapper = render()
    const play = wrapper.get('.play')
    await wrapper.get('.step').trigger('click')
    expect(wrapper.get('.detail').text()).toContain('结果共 3 条')
    expect(wrapper.text()).not.toContain('hidden-value')
    await play.trigger('click')
    expect(wrapper.text()).toContain('只读回放 · 1 / 3')
    await vi.advanceTimersByTimeAsync(1800)
    expect(wrapper.get('.detail').text()).toContain('检索到 1 个知识片段')
    expect(wrapper.text()).not.toContain('private-text')
    await play.trigger('click')
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrapper.text()).toContain('2 / 3')
    await wrapper.get('[aria-label="上一步"]').trigger('click')
    expect(wrapper.text()).toContain('1 / 3')
    await wrapper.get('[aria-label="下一步"]').trigger('click')
    await play.trigger('click')
    await vi.advanceTimersByTimeAsync(1800)
    expect(play.text()).toBe('重新播放')
    expect(wrapper.text()).not.toContain('secret-value')
    expect(wrapper.get('.detail').text()).toContain('此步骤失败')
    expect(vi.getTimerCount()).toBe(0)
    await play.trigger('click')
    expect(wrapper.text()).toContain('1 / 3')
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('按稳定步骤标识保留选择，只关联同工具和序号的已加载证据', async () => {
    const wrapper = render()
    await wrapper.get('.step').trigger('click')
    await wrapper.setProps({
      steps: [steps[1]!, steps[0]!],
      evidence: [
        { id: 'match-1', seq: 1, toolName: 'ticket.search', confirmed: true },
        { id: 'wrong-tool', seq: 1, toolName: 'kb.search', confirmed: false },
        { id: 'wrong-seq', seq: 2, toolName: 'ticket.search', confirmed: false },
      ],
    })
    expect(wrapper.get('.detail').text()).toContain('match-1')
    expect(wrapper.text()).not.toContain('wrong-')
    await wrapper.setProps({ steps: [steps[1]!] })
    expect(wrapper.find('.detail').exists()).toBe(false)
    expect(wrapper.find('.play').exists()).toBe(false)
  })

  it('任务恢复运行时退出回放，待执行计划不参与播放', async () => {
    vi.useFakeTimers()
    const wrapper = render()
    await wrapper.get('.play').trigger('click')
    await wrapper.setProps({ canReplay: false })
    expect(wrapper.find('.play').exists()).toBe(false)
    expect(wrapper.find('.detail').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    await wrapper.setProps({ canReplay: true, steps: [...steps, { ...steps[2]!, id: 'd', status: 'PENDING' }] })
    expect(wrapper.find('.play').exists()).toBe(false)
  })

  it('兼容旧格式，缺失、非法和倒序时间不产生虚假间隔', async () => {
    for (const at of [null, false, '', 'x', -5]) {
      expect(parseStepObservation(JSON.stringify({ at, observation: 'ok' })).at).toBeUndefined()
    }
    expect(parseStepObservation('旧记录')).toEqual({ observation: '旧记录' })
    const wrapper = render()
    expect(wrapper.findAll('.gap').map(gap => gap.text())).toEqual(['距上一步 1.5s'])
    await wrapper.setProps({ steps: [steps[0]!, { ...steps[1]!, at: undefined }, steps[2]!] })
    expect(wrapper.find('.gap').exists()).toBe(false)
  })
})
