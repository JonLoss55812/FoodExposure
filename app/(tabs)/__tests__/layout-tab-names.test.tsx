/**
 * Tab accessible names. The tab bar hides its text labels
 * (`tabBarShowLabel: false`), but React Navigation still builds each tab's
 * accessible name from `options.title`, falling back to the route name. With
 * no title, VoiceOver announced the Home tab as "index, tab, 1 of 5".
 */
import React from 'react';
import { render, act } from '@testing-library/react';

const mockScreens: { name: string; options: any }[] = [];
jest.mock('expo-router', () => {
  const Tabs = ({ children }: { children: React.ReactNode }) => children;
  Tabs.Screen = (props: { name: string; options: any }) => {
    mockScreens.push(props);
    return null;
  };
  return { useRouter: () => ({ replace: jest.fn() }), Tabs };
});
jest.mock('@/src/db/client', () => ({ db: {} }));

import TabLayout from '../_layout';

describe('TabLayout tab names', () => {
  beforeEach(() => {
    mockScreens.length = 0;
  });

  it('gives every tab a human title instead of its route name', async () => {
    await act(async () => {
      render(<TabLayout />);
    });
    const titles = Object.fromEntries(mockScreens.map((s) => [s.name, s.options.title]));
    expect(titles).toEqual({
      index: 'Home',
      log: 'Log',
      foods: 'Foods',
      progress: 'Progress',
      settings: 'Settings',
    });
  });

  it('shows the same word under the icon as the title announces', async () => {
    await act(async () => {
      render(<TabLayout />);
    });
    for (const screen of mockScreens) {
      const { getByText, unmount } = render(screen.options.tabBarIcon({ focused: false }));
      expect(getByText(screen.options.title)).toBeTruthy();
      unmount();
    }
  });
});
