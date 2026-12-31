#!/bin/bash
set -euo pipefail
scheme="${1:?scheme required}"
case "$scheme" in
  LakesideOps) ;;
  Andy)
    test_args=(test -only-testing:AndyTests -only-testing:AndyUITests/LaunchTests)
    ;;
  *) exit 2 ;;
esac
# Andy's job starts its simulator early and leaves the choice here.
simulator_id=$(cat build/simulator-id 2>/dev/null || xcrun simctl list devices available -j | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(v["udid"] for k,vs in sorted(d["devices"].items(), reverse=True) if "iOS" in k for v in vs if v["name"].startswith("iPhone")))')
# Simulator-only ad hoc entitlements let the sign-in test exercise real Keychain storage.
retry_args=(-parallel-testing-enabled NO)
if [[ "$scheme" == "LakesideOps" ]]; then
retry_args+=(-retry-tests-on-failure -test-iterations 3)
test_args=(test)
case "${OPS_TEST_SCOPE:-full}" in
  full) ;;
  critic) retry_args=(-parallel-testing-enabled NO); test_args+=(-only-testing:OpsUITests/LaunchTests/testCriticScreens) ;;
  review)
    retry_args=(-parallel-testing-enabled NO)
    test_args+=(-only-testing:OpsSessionTests -only-testing:OpsUITests/LaunchTests/testReviewScreensInLight -only-testing:OpsUITests/LaunchTests/testReviewScreensInOLED -only-testing:OpsUITests/LaunchTests/testVoiceScreensInLight -only-testing:OpsUITests/LaunchTests/testVoiceScreensInOLED)
    ;;
  owner)
    test_args+=(
      -only-testing:OpsSessionTests
      -only-testing:OpsUITests/LaunchTests/testChatShellInLightAndOLEDThemes
      -only-testing:OpsUITests/LaunchTests/testTicketSupervisionTakeDirectAndHandBack
      -only-testing:OpsUITests/LaunchTests/testTicketQueueShowsBlockedWaitAndNextCheck
      -only-testing:OpsUITests/LaunchTests/testActivityApprovalsPlanAndLiveWork
      -only-testing:OpsUITests/LaunchTests/testTicketFollowUpStaysReachableInAConversationWithHistory
      -only-testing:OpsUITests/LaunchTests/testNativeSignInAndCancellation
      -only-testing:OpsUITests/KeirGamesUITests/testTicketQuestionsAreOnlyForAHouseDivided
      -only-testing:OpsUITests/LaunchTests/testKeirReopensTheLastPrivateConversationAfterForceQuit
      -only-testing:OpsUITests/KeirGamesUITests/testSelectAGameSeeWhatKeirCanReadAndAskInTheConversation
    )
    ;;
  computer) test_args+=(-only-testing:OpsSessionTests -only-testing:OpsUITests/LaunchTests/testComputerInputUncertaintyInspectionAndClose -only-testing:OpsUITests/LaunchTests/testCancelledComputerInspectionAndExplicitDiscard -only-testing:OpsUITests/LaunchTests/testChoicesModelSwitchAndConcurrentWork -only-testing:OpsUITests/LaunchTests/testKeirThreadDecisionAndReply -only-testing:OpsUITests/LaunchTests/testWatchesMemoryAndThreads) ;;
  connection) test_args+=(-only-testing:OpsSessionTests -only-testing:OpsUITests/LaunchTests/testKeirUnavailableKeepsDraftAndRetriesConnection -only-testing:OpsUITests/LaunchTests/testKeirThreadDecisionAndReply) ;;
  metrics) test_args+=(-only-testing:OpsSessionTests -only-testing:OpsUITests/LaunchTests/testKeirDashboardMetricsAndMonitoring -only-testing:OpsUITests/LaunchTests/testKeirDashboardDoesNotInventMissingMetrics) ;;
  redesign) test_args+=(-only-testing:OpsSessionTests -only-testing:OpsUITests/LaunchTests/testFeedWithBriefIdeasAndUpcoming -only-testing:OpsUITests/LaunchTests/testKeirThreadDecisionAndReply -only-testing:OpsUITests/LaunchTests/testProgressUpdatesStayInChatWithoutAStandingQueue -only-testing:OpsUITests/LaunchTests/testAttentionCountsMatchAcrossScreens -only-testing:OpsUITests/LaunchTests/testKeirToolsMenuDoesNotDuplicateOps -only-testing:OpsUITests/LaunchTests/testBrokenStatusTextNeverBecomesAStatus -only-testing:OpsUITests/LaunchTests/testOpsSystemsDrillDowns -only-testing:OpsUITests/LaunchTests/testIdeasSwipeTriage -only-testing:OpsUITests/LaunchTests/testRedesignEvidenceScreens -only-testing:OpsUITests/LaunchTests/testAccessibilityTextSizeKeepsPrimaryActionsReachable -only-testing:OpsUITests/LaunchTests/testChatShellInLightAndOLEDThemes -only-testing:OpsUITests/LaunchTests/testComposerSwapsMicrophoneForSendAndShowsRouting -only-testing:OpsUITests/LaunchTests/testNativeStopStartAndYoloControls -only-testing:OpsUITests/LaunchTests/testConversationIsHomeAndContextChipOpensInbox -only-testing:OpsUITests/LaunchTests/testTicketFollowUpStaysReachableInAConversationWithHistory) ;;
  *) exit 2 ;;
esac
fi
# Screenshots only when asked for. xcodebuild hands TEST_RUNNER_ values to the tests without the prefix.
if [[ -n "${ANDY_SCREENS:-}" ]]; then export TEST_RUNNER_ANDY_SCREENS=1; fi
# An app that spins for half a minute is stuck. Say where, once, so a failed run explains itself.
if [[ "$scheme" == "Andy" ]]; then
  (
    busy=0 last=
    while sleep 5; do
      pid=$(pgrep -x Andy | head -1) || { busy=0; continue; }
      # Every test starts the app anew, and starting is busy too.
      [[ "$pid" == "$last" ]] || busy=0
      last=$pid
      cpu=$(ps -o %cpu= -p "$pid" | tr ',' '.' | cut -d. -f1 | tr -d ' ')
      if [[ "${cpu:-0}" -ge 85 ]]; then busy=$((busy + 1)); else busy=0; fi
      if [[ "$busy" -eq 6 ]]; then
        echo "STUCK: Andy has used a whole core for 30 seconds"
        sample "$pid" 3 -mayDie > build/stuck.txt 2>/dev/null || true
        sed -n '1,140p' build/stuck.txt | cut -c1-230
        echo "STUCK: Andy's own code in that sample"
        grep -F 'in Andy.debug.dylib' build/stuck.txt | tr -d '+!:|' | sort -u | head -60 | cut -c1-300 || true
        break
      fi
    done
  ) &
  watcher=$!
  trap 'kill "$watcher" 2>/dev/null || true' EXIT
fi
xcodebuild "${test_args[@]}" -project LakesideOps.xcodeproj -scheme "$scheme" \
  -destination "platform=iOS Simulator,id=$simulator_id" \
  -derivedDataPath "build/$scheme" -resultBundlePath "build/$scheme.xcresult" \
  "${retry_args[@]}" CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
if [[ "$scheme" == "Andy" && -n "${ANDY_SCREENS:-}" ]]; then
  # A recording with every animation on, to be watched by eye. It never decides the result.
  xcrun simctl boot "$simulator_id" 2>/dev/null || true
  mkdir -p build/Andy-screenshots
  xcrun simctl io "$simulator_id" recordVideo --codec h264 --force build/Andy-motion.mp4 &
  recorder=$!
  xcodebuild test-without-building -project LakesideOps.xcodeproj -scheme Andy \
    -destination "platform=iOS Simulator,id=$simulator_id" -derivedDataPath build/Andy \
    -only-testing:AndyUITests/MotionTests -parallel-testing-enabled NO > build/Andy-motion.log 2>&1 || echo "motion recording run did not finish cleanly"
  kill -INT "$recorder" || true
  wait "$recorder" || true
fi
python3 scripts/verify-native.py "build/$scheme/Build/Products/Debug-iphonesimulator/$scheme.app" "$scheme"
