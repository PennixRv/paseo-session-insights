import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from "react";
export * from "@getpaseo/plugin/client";

// Only app-injected hosts, controls and native primitives are simulated; SDK state hooks/providers are real.
const Hosts = createContext<any>(null);
export function TestHosts({ source, children }: { source: any; children: ReactNode }) {
  return createElement(Hosts.Provider, { value: source }, children);
}
export function useHosts() {
  const source = useContext(Hosts);
  return useSyncExternalStore(source.subscribe, source.hosts);
}
export const View = (props: any) => createElement("View", props, props.children);
export const Text = (props: any) => createElement("Text", props, props.children);
export const ScrollView = View;
export const Modal = View;
export const Pressable = (props: any) => createElement("Pressable", props,
  typeof props.children === "function" ? props.children({ hovered: false, focused: false, pressed: false }) : props.children);
export const Icon = (props: any) => createElement("Icon", props);
export const Platform = { OS: "web" };
export const StyleSheet = { absoluteFill: { position: "absolute" }, create: (value: any) => value };
export const AppState = { currentState: "active", addEventListener: () => ({ remove() {} }) };
export const AccessibilityInfo = {
  addEventListener: () => ({ remove() {} }), isReduceMotionEnabled: async () => true, setAccessibilityFocus() {},
};
export const useWindowDimensions = () => ({ width: 1280, height: 900, scale: 1, fontScale: 1 });
export const findNodeHandle = () => null;
export const Animated = { Value: class {}, timing() { throw Error("unexpected animation in reduced-motion fixture"); } };
export const Easing = { ease: undefined, out: (value: any) => value };
export const copied: string[] = [];
export const copyText = async (value: string) => { copied.push(value); };
const toast = { show() {}, error() {} };
export const useToast = () => toast;
export const openExternalUrl = () => { throw Error("unexpected navigation"); };
