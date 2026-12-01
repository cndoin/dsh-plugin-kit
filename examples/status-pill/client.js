window.__ModuleLoader__.load({
  id: 'status-pill',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function Decoration() {
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            padding: '2px 8px',
            borderRadius: 999,
            background: 'var(--dsh-color-surface-muted, rgba(127,127,127,.16))',
            color: 'inherit',
          },
        },
        h('span', { 'aria-hidden': true }, '\u2713'),
        h('span', null, 'status-pill'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'status-pill', order: 5 },
            Decoration,
          ),
        )
      },
    }
  },
})
