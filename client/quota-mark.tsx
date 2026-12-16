import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing } from "react-native";
import { quotaIcon } from "./quota-display.ts";
import { pillIconSize, usePillMotion } from "./pill-style.tsx";

export function QuotaMark({ used, color, track, fresh }: {
  used?: number; color: string; track: string; fresh: boolean;
}) {
  const moving = usePillMotion(fresh);
  const [display, setDisplay] = useState(used);
  const previous = useRef(used);
  useEffect(() => {
    const from = previous.current;
    if (!moving || used === undefined || from === undefined || from === used) {
      previous.current = used;
      setDisplay(used);
      return;
    }
    const value = new Animated.Value(from);
    const id = value.addListener(({ value: current }) => { previous.current = current; setDisplay(current); });
    const animation = Animated.timing(value, {
      toValue: used, duration: 320, easing: Easing.out(Easing.ease), useNativeDriver: false, isInteraction: false,
    });
    animation.start(({ finished }) => {
      if (finished) { previous.current = used; setDisplay(used); }
    });
    return () => { value.removeListener(id); animation.stop(); };
  }, [used, moving]);
  return <Icon icon={quotaIcon(moving && used !== undefined ? display ?? used : used, track)}
    size={pillIconSize} color={color} />;
}
