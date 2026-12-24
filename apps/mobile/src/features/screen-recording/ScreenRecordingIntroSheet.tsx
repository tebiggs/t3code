import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetIntro } from "../../components/ui/SheetIntro";
import {
  mobilePreferencesAtom,
  saveMobilePreferences,
  screenRecordingFromPreferences,
} from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { recordScreenIntoDraft, type ScreenRecordingRequest } from "./screenRecording";

type ScreenRecordingIntroSheetProps = StaticScreenProps<ScreenRecordingRequest>;

/** Shown before the first screen recording, so the microphone is never recorded unannounced. */
export function ScreenRecordingIntroSheet(props: ScreenRecordingIntroSheetProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [pickedMicrophone, setPickedMicrophone] = useState<boolean | null>(null);
  const [starting, setStarting] = useState(false);
  const microphone =
    pickedMicrophone ??
    screenRecordingFromPreferences(
      AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : undefined,
    ).microphone;

  const start = async () => {
    // Closing first: a sheet dismissed while the save runs would otherwise pop the screen under it.
    if (!navigation.isFocused()) return;
    setStarting(true);
    navigation.goBack();
    await savePreferences({
      screenRecordingIntroSeen: true,
      screenRecordingMicrophone: microphone,
    });
    await recordScreenIntoDraft(props.route.params);
  };

  return (
    <FitSheet
      header={<SheetHeader title={gt`Record screen`} onClose={() => navigation.goBack()} />}
      showsVerticalScrollIndicator={false}
      footer={
        <View className="flex-row items-center gap-3">
          <View className="flex-1">
            <Button
              label={gt`Cancel`}
              tone="secondary"
              fullWidth
              onPress={() => navigation.goBack()}
            />
          </View>
          <View className="flex-1">
            <Button
              label={gt`Start recording`}
              icon="record.circle"
              tone="primary"
              fullWidth
              loading={starting}
              onPress={() => void start()}
            />
          </View>
        </View>
      }
    >
      <SheetIntro
        title={
          microphone
            ? gt`T3 Code records your whole screen and your microphone`
            : gt`T3 Code records your whole screen`
        }
        description={gt`Recording continues in other apps until you stop it from the composer, the notification, or your phone's screen sharing indicator. The video is attached to your message.`}
      />
      <ListSection>
        <ListToggleRow
          label={gt`Record microphone`}
          description={gt`You can change this later in Chat settings.`}
          value={microphone}
          disabled={starting}
          onValueChange={setPickedMicrophone}
        />
      </ListSection>
    </FitSheet>
  );
}
