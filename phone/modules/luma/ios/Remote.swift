import UIKit
final class Remote:UIViewController {
  let c:Connection
  private let hint=UILabel()
  private var moving=false
  private var delta=CGPoint.zero
  init(_ connection:Connection){c=connection;super.init(nibName:nil,bundle:nil)}
  required init?(coder:NSCoder){fatalError()}
  override func viewWillAppear(_ animated:Bool){
    super.viewWillAppear(animated)
    navigationController?.setToolbarHidden(true,animated:false)
  }
  override func viewDidLoad(){
    super.viewDidLoad()
    title="Remote"
    view.backgroundColor = .systemGroupedBackground
    let stack=UIStackView()
    stack.axis = .vertical;stack.spacing=16
    stack.translatesAutoresizingMaskIntoConstraints=false
    view.addSubview(stack)
    let guide=view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo:guide.topAnchor,constant:18),stack.leftAnchor.constraint(equalTo:guide.leftAnchor,constant:20),stack.rightAnchor.constraint(equalTo:guide.rightAnchor,constant:-20)])
    hint.numberOfLines=0;hint.text="On Windows, open Tools → Continuity → Allow.";hint.textColor = .secondaryLabel
    stack.addArrangedSubview(hint)
    let pad=UILabel()
    pad.text="Slide to move · Tap to click";pad.textAlignment = .center
    pad.heightAnchor.constraint(equalTo:guide.heightAnchor,multiplier:0.38).isActive=true
    pad.layer.cornerRadius=28;pad.clipsToBounds=true;pad.backgroundColor = .secondarySystemGroupedBackground
    pad.isUserInteractionEnabled=true
    pad.addGestureRecognizer(UIPanGestureRecognizer(target:self,action:#selector(movePointer(_:))))
    pad.addGestureRecognizer(UITapGestureRecognizer(target:self,action:#selector(click)))
    stack.addArrangedSubview(pad)
    let field=UITextField();field.placeholder="Text to type on PC";field.borderStyle = .roundedRect
    stack.addArrangedSubview(field)
    let row=UIStackView();row.distribution = .fillEqually;row.spacing=8
    for (name,key) in [("Back","left"),("Next","right"),("Right click","context"),("Type","type")] {
      var config=UIButton.Configuration.tinted();config.title=name
      row.addArrangedSubview(UIButton(configuration:config,primaryAction:UIAction { [weak self] _ in
        self?.send(key,key=="type" ? field.text ?? "" : "")
      }))
    }
    stack.addArrangedSubview(row)
  }
  @objc func click(){send("click","")}
  @objc func movePointer(_ pan:UIPanGestureRecognizer){
    let point=pan.translation(in:view);pan.setTranslation(.zero,in:view)
    delta.x+=point.x*2;delta.y+=point.y*2
    flush()
  }
  func flush(){
    if moving || (abs(delta.x)<1 && abs(delta.y)<1) {return}
    moving=true
    let payload="\(Int(delta.x)),\(Int(delta.y))";delta = .zero
    send("move",payload)
  }
  func send(_ key:String,_ value:String){
    Task {
      do { _=try await c.post("remote",key,Data(value.utf8));hint.text="Connected" }
      catch {hint.text=error is URLError ? "Connection lost. Pair again." : "Open Windows Tools → Continuity → Allow."}
      if key=="move" {moving=false;flush()}
    }
  }
}
