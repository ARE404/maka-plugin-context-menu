/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import { colorScheme, platform, Text, View, type JSX, type ViewStyle } from 'nsh';
import { Button as BaseButton, Tooltip } from 'nsh/base';
import { PanelIcon, type PanelIconName } from './icons';

const DARK = {
  background: '#111418',
  surface: '#1d2025',
  raised: '#21252b',
  text: '#eef1f5',
  secondary: '#c3c9d1',
  muted: '#8e97a2',
  accent: '#6cbcf0',
  onAccent: '#0f1215',
  action: '#eef1f5',
  actionHover: '#d3d9e1',
  onAction: '#12161c',
  danger: '#f48a8a',
  warning: '#e7b86b',
  line: '#eef1f51c',
  lineSoft: '#eef1f512',
  sidebar: '#1b1e22',
  hover: '#eef1f514',
  active: '#eef1f522',
  selected: '#6cbcf024',
  dangerFill: '#f48a8a20',
  dangerHover: '#f48a8a30',
} as const;

const LIGHT = {
  background: '#ffffff',
  surface: '#f3f5f7',
  raised: '#e9ecf0',
  text: '#12161c',
  secondary: '#3d444e',
  muted: '#5f6772',
  accent: '#1a6aa8',
  onAccent: '#ffffff',
  action: '#12161c',
  actionHover: '#2d343e',
  onAction: '#ffffff',
  danger: '#c43c3c',
  warning: '#9a5b00',
  line: '#12161c17',
  lineSoft: '#12161c0f',
  sidebar: '#f8f9fa',
  hover: '#12161c0d',
  active: '#12161c17',
  selected: '#1a6aa81a',
  dangerFill: '#c43c3c14',
  dangerHover: '#c43c3c22',
} as const;

const isDark = () => platform.idiom === 'terminal' || colorScheme() !== 'light';
const palette = () => (isDark() ? DARK : LIGHT);

export const C = {
  get panel() {
    return palette().background;
  },
  get chrome() {
    return palette().sidebar;
  },
  get card() {
    return isDark() ? DARK.raised : LIGHT.surface;
  },
  get floating() {
    return isDark() ? DARK.surface : LIGHT.background;
  },
  get text() {
    return palette().text;
  },
  get secondary() {
    return palette().secondary;
  },
  get muted() {
    return palette().muted;
  },
  get accent() {
    return palette().accent;
  },
  get onAccent() {
    return palette().onAccent;
  },
  get action() {
    return palette().action;
  },
  get actionHover() {
    return palette().actionHover;
  },
  get onAction() {
    return palette().onAction;
  },
  get danger() {
    return palette().danger;
  },
  get warning() {
    return palette().warning;
  },
  get line() {
    return palette().line;
  },
  get lineSoft() {
    return palette().lineSoft;
  },
  get hover() {
    return palette().hover;
  },
  get active() {
    return palette().active;
  },
  get selected() {
    return palette().selected;
  },
  get dangerFill() {
    return palette().dangerFill;
  },
  get dangerHover() {
    return palette().dangerHover;
  },
};

export const PILL = 999;
export const radius = (n: number) => n;
export const lineWidth = () => 1;

export const fontSizes = {
  micro: 10,
  caption: 11,
  small: 12,
  secondary: 13,
  body: 14,
  title: 16,
} as const;

export const fontWeights = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

export const secondaryTextStyle = {
  fontSize: fontSizes.secondary,
  lineHeight: 18,
  fontWeight: fontWeights.regular,
};

export const captionTextStyle = {
  fontSize: fontSizes.small,
  lineHeight: 16,
  fontWeight: fontWeights.regular,
};

export const quietFocusStyle = () => ({
  outlineWidth: 2,
  outlineColor: C.accent,
  outlineOffset: -2,
});

export function QuickKeycap(props: { label: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: radius(4),
        backgroundColor: C.card,
        borderWidth: lineWidth(),
        borderColor: C.lineSoft,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          fontSize: fontSizes.caption,
          lineHeight: 16,
          fontWeight: fontWeights.medium,
          color: C.secondary,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function IconButton(props: {
  icon: PanelIconName;
  label: string;
  tooltip?: string;
  compact?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const dim = props.compact ? 26 : 30;
  return (
    <BaseButton
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        width: dim,
        height: dim,
        borderRadius: radius(6),
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
      hoverStyle={{ backgroundColor: C.hover }}
      activeStyle={{ backgroundColor: C.active }}
      focusVisibleStyle={quietFocusStyle()}
      disabledStyle={{ opacity: 0.38 }}
    >
      <PanelIcon name={props.icon} size={15} color={C.secondary} />
      <If when={Boolean(props.tooltip)}>
        <Tooltip
          style={{
            borderRadius: radius(6),
            paddingHorizontal: 8,
            paddingVertical: 4,
            backgroundColor: C.floating,
            borderWidth: lineWidth(),
            borderColor: C.line,
          }}
        >
          <Text style={{ fontSize: fontSizes.small, lineHeight: 16, color: C.text }}>
            {props.tooltip ?? ''}
          </Text>
        </Tooltip>
      </If>
    </BaseButton>
  );
}

export function ActionButton(props: {
  label: string;
  icon?: PanelIconName;
  tone?: 'default' | 'quiet' | 'primary' | 'danger';
  disabled?: boolean;
  style?: ViewStyle;
  onPress(): void;
}) {
  const tone = () => props.tone ?? 'default';
  const fg = () => {
    switch (tone()) {
      case 'primary':
        return C.onAction;
      case 'danger':
        return C.danger;
      case 'quiet':
        return C.secondary;
      default:
        return C.text;
    }
  };
  const bg = () => {
    switch (tone()) {
      case 'primary':
        return C.action;
      case 'danger':
        return C.dangerFill;
      case 'quiet':
        return 'transparent';
      default:
        return C.card;
    }
  };
  const hoverBg = () => {
    switch (tone()) {
      case 'primary':
        return C.actionHover;
      case 'danger':
        return C.dangerHover;
      default:
        return C.hover;
    }
  };
  const border = () => {
    switch (tone()) {
      case 'primary':
        return C.action;
      case 'danger':
        return C.danger;
      case 'quiet':
        return C.lineSoft;
      default:
        return C.line;
    }
  };

  return (
    <BaseButton
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        height: 28,
        paddingHorizontal: 10,
        borderRadius: radius(7),
        backgroundColor: bg(),
        borderWidth: lineWidth(),
        borderColor: border(),
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        flexShrink: 0,
        ...(props.style ?? {}),
      }}
      hoverStyle={{ backgroundColor: hoverBg() }}
      activeStyle={{ backgroundColor: C.active }}
      focusVisibleStyle={quietFocusStyle()}
      disabledStyle={{ opacity: 0.42 }}
    >
      <If when={props.icon !== undefined}>
        <PanelIcon name={props.icon ?? 'info'} size={13} color={fg()} />
      </If>
      <Text
        style={{
          fontSize: fontSizes.small,
          lineHeight: 16,
          fontWeight: fontWeights.medium,
          color: fg(),
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

export function ToggleChip(props: {
  accessibilityLabel: string;
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange(): void;
}) {
  return (
    <BaseButton
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      onPress={props.onChange}
      style={{
        height: 24,
        paddingHorizontal: 9,
        borderRadius: radius(PILL),
        backgroundColor: props.checked ? C.selected : C.card,
        borderWidth: lineWidth(),
        borderColor: props.checked ? C.accent : C.line,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
      hoverStyle={{ backgroundColor: C.hover }}
      activeStyle={{ backgroundColor: C.active }}
      focusVisibleStyle={quietFocusStyle()}
      disabledStyle={{ opacity: 0.45 }}
    >
      <Text
        style={{
          fontSize: fontSizes.caption,
          lineHeight: 15,
          fontWeight: fontWeights.medium,
          color: props.checked ? C.accent : C.muted,
        }}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

export function SegmentedButtons(props: {
  value: string;
  choices: readonly { value: string; label: string }[];
  onChange(value: string): void;
}) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      <Each of={props.choices} key={(item: { value: string; label: string }) => item.value}>
        {(choice) => {
          const active = () => choice().value === props.value;
          return (
            <BaseButton
              selected={active()}
              onPress={() => props.onChange(choice().value)}
              style={{
                height: 26,
                paddingHorizontal: 10,
                borderRadius: radius(6),
                backgroundColor: active() ? C.selected : C.card,
                borderWidth: lineWidth(),
                borderColor: active() ? C.accent : C.lineSoft,
                alignItems: 'center',
                justifyContent: 'center',
              }}
              hoverStyle={{ backgroundColor: C.hover }}
              activeStyle={{ backgroundColor: C.active }}
              focusVisibleStyle={quietFocusStyle()}
            >
              <Text
                style={{
                  fontSize: fontSizes.small,
                  lineHeight: 16,
                  fontWeight: active() ? fontWeights.medium : fontWeights.regular,
                  color: active() ? C.accent : C.secondary,
                }}
              >
                {choice().label}
              </Text>
            </BaseButton>
          );
        }}
      </Each>
    </View>
  );
}

export function InlineCallout(props: {
  tone: 'info' | 'danger' | 'warning';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const color = () =>
    props.tone === 'danger' ? C.danger : props.tone === 'warning' ? C.warning : C.secondary;
  const bg = () => (props.tone === 'danger' ? C.dangerFill : C.card);
  const border = () =>
    props.tone === 'danger' ? C.danger : props.tone === 'warning' ? C.warning : C.line;

  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: radius(8),
        backgroundColor: bg(),
        borderWidth: lineWidth(),
        borderColor: border(),
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <PanelIcon
          name={props.tone === 'danger' ? 'statusError' : 'info'}
          size={14}
          color={color()}
        />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: fontSizes.small,
            lineHeight: 17,
            color: color(),
          }}
        >
          {props.message}
        </Text>
      </View>
      <If when={Boolean(props.actionLabel && props.onAction)}>
        <ActionButton
          label={props.actionLabel ?? ''}
          tone="quiet"
          onPress={() => props.onAction?.()}
        />
      </If>
    </View>
  );
}
