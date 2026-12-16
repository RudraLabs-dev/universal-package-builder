import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_web/main.dart';

void main() {
  test('greeting', () => expect(greeting('ci'), 'Hello, ci!'));

  testWidgets('renders the greeting', (tester) async {
    await tester.pumpWidget(const HelloApp());
    expect(find.text('Hello, web!'), findsOneWidget);
  });
}
