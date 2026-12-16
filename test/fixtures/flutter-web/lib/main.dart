import 'package:flutter/widgets.dart';

String greeting(String name) => 'Hello, $name!';

class HelloApp extends StatelessWidget {
  const HelloApp({super.key});

  @override
  Widget build(BuildContext context) =>
      Center(child: Text(greeting('web'), textDirection: TextDirection.ltr));
}

void main() => runApp(const HelloApp());
